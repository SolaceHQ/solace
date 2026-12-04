import "server-only";
import { db } from "@/lib/db";
import { newId } from "@/lib/security/crypto";
import { normalizeSdk, type SdkRunMeta } from "@/lib/agents/adapters/sdk";
import { buildReport } from "@/lib/agents/normalized";
import { logActivity, shortName } from "@/lib/workspace/service";
import type { AgentReport } from "@/lib/agents/types";
import type { Capture, IngestEvent } from "./contract";
import { ingestLimits } from "./limits";

/**
 * SDK runs -> investigations. One investigation per run (ingest_runs.investigation_id is set once).
 *
 * Idempotent and monotonic: each accepted batch increments the run's events_version; a build records
 * the version it read, and its write is a single statement that only succeeds when that version is
 * newer than the one already built (built_version). Concurrent or repeated builds therefore never
 * replace a report with an older one, and the same events always give the same report.
 */
type RunRow = {
  workspace_id: string;
  run_id: string;
  name: string | null;
  agent: string | null;
  model: string | null;
  sdk: string | null;
  capture: Capture | string | null;
  end_event_id: string | null;
  end_status: string | null;
  end_dropped: number | null;
  conflicting_ends: number;
  late_events: number;
  events_count: number;
  max_seq: number | null;
  first_event_at: string | Date | null;
  last_event_at: string | Date | null;
  last_received_at: string | Date;
  events_version: number;
  built_version: number;
  built_at: string | Date | null;
  investigation_id: string | null;
};
const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
const parse = <T>(v: T | string | null): T | null => (typeof v === "string" ? (JSON.parse(v) as T) : v);

async function runRow(workspaceId: string, runId: string): Promise<RunRow | null> {
  const [r] = await (await db()).query<RunRow>("SELECT * FROM ingest_runs WHERE workspace_id = $1 AND run_id = $2", [workspaceId, runId]);
  return r ?? null;
}

/** Reconstruct a run from its stored events. Pure apart from reading. */
export async function reconstructRun(workspaceId: string, runId: string): Promise<{ report: AgentReport; version: number; run: RunRow } | null> {
  const run = await runRow(workspaceId, runId);
  if (!run) return null;
  const rows = await (await db()).query<{ payload: IngestEvent | string; received_at: string | Date }>(
    "SELECT payload, received_at FROM ingest_events WHERE workspace_id = $1 AND run_id = $2 ORDER BY seq, ts, event_id",
    [workspaceId, runId],
  );
  const lim = ingestLimits();
  const meta: SdkRunMeta = {
    runId,
    name: run.name,
    agent: run.agent,
    model: run.model,
    capture: parse<Capture>(run.capture),
    endEventId: run.end_event_id,
    endDropped: run.end_dropped,
    conflictingEnds: run.conflicting_ends,
    lateEvents: run.late_events,
    lastReceivedAt: iso(run.last_received_at)!,
  };
  const now = Date.now();
  const run_ = normalizeSdk(meta, rows.map((r) => ({ event: parse<IngestEvent>(r.payload)!, receivedAt: iso(r.received_at)! })), {
    fetchedAt: new Date(now).toISOString(),
    now,
    staleRunMinutes: lim.staleRunMinutes,
    skewMinutes: lim.skewMinutes,
  });
  return { report: buildReport(run_), version: run.events_version, run };
}

/**
 * Build (or rebuild) the investigation of a run. Returns its id, or null when the run does not exist.
 * A build that lost the race to a newer one writes nothing and returns the existing id.
 */
export async function buildRunInvestigation(workspaceId: string, runId: string): Promise<string | null> {
  const built = await reconstructRun(workspaceId, runId);
  if (!built) return null;
  const { report, version, run } = built;
  const d = await db();
  // Reserve the investigation id once per run.
  const proposed = newId("inv");
  const [reserved] = await d.query<{ investigation_id: string }>(
    "UPDATE ingest_runs SET investigation_id = $3 WHERE workspace_id = $1 AND run_id = $2 AND investigation_id IS NULL RETURNING investigation_id",
    [workspaceId, runId, proposed],
  );
  const isNew = !!reserved;
  const name = (report.conversation.title?.trim() || `Run ${runId.slice(0, 12)}`).slice(0, 200);
  const [written] = await d.query<{ id: string }>(
    `WITH claim AS (
       UPDATE ingest_runs SET built_version = $3, built_at = now()
        WHERE workspace_id = $1 AND run_id = $2 AND built_version < $3
        RETURNING investigation_id
     )
     INSERT INTO investigations (id, workspace_id, agent_id, source, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity)
     SELECT claim.investigation_id, $1, NULL, 'sdk', $2, $4, 'completed', $5, $6, $7, $8, $9 FROM claim
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, execution_status = EXCLUDED.execution_status, report = EXCLUDED.report,
       events_count = EXCLUDED.events_count, findings_count = EXCLUDED.findings_count, max_severity = EXCLUDED.max_severity, updated_at = now()
       -- Only ever this workspace's own SDK report for this run, whatever the id.
       WHERE investigations.workspace_id = EXCLUDED.workspace_id AND investigations.source = 'sdk' AND investigations.source_ref = EXCLUDED.source_ref
     RETURNING id`,
    [workspaceId, runId, version, name, report.conversation.executionStatus, JSON.stringify(report), report.stats.events, report.findings.length, report.findings[0]?.severity ?? null],
  );
  const id = written?.id ?? reserved?.investigation_id ?? run.investigation_id ?? (await runRow(workspaceId, runId))?.investigation_id ?? null;
  if (isNew && written) await logActivity(workspaceId, "investigation-created", `Investigated SDK run "${shortName(name)}": ${report.summary}`, { investigationId: written.id });
  return id;
}

/**
 * After an ingest request (off the response path): build the investigations of `runIds` that are due,
 * i.e. ended runs whose stored report is older than their events. Runs that ended in that request are
 * built at once; late events rebuild at most once per `rebuildMinSeconds`.
 */
export async function buildDueRuns(workspaceId: string, runIds: string[], endedNow: string[]): Promise<number> {
  if (!runIds.length) return 0;
  const due = await (await db()).query<{ run_id: string }>(
    `SELECT run_id FROM ingest_runs WHERE workspace_id = $1 AND run_id = ANY($2::text[]) AND end_event_id IS NOT NULL AND events_version > built_version
       AND (built_at IS NULL OR built_at < now() - make_interval(secs => $3) OR run_id = ANY($4::text[]))`,
    [workspaceId, runIds, ingestLimits().rebuildMinSeconds, endedNow],
  );
  for (const r of due) await buildRunInvestigation(workspaceId, r.run_id);
  return due.length;
}

/**
 * Durable fallback for `buildDueRuns`: post-response work can be lost (instance stopped, time limit),
 * so workspace page loads also build, a few at a time, every ended run whose report is missing or
 * older than its events. Nothing is lost meanwhile: the events are stored, and the run is listed.
 */
export async function buildPendingRuns(workspaceId: string, limit = 5): Promise<number> {
  const due = await (await db()).query<{ run_id: string }>(
    `SELECT run_id FROM ingest_runs WHERE workspace_id = $1 AND end_event_id IS NOT NULL AND events_version > built_version
       AND (built_at IS NULL OR built_at < now() - make_interval(secs => $2))
     ORDER BY last_received_at LIMIT $3`,
    [workspaceId, ingestLimits().rebuildMinSeconds, limit],
  );
  for (const r of due) await buildRunInvestigation(workspaceId, r.run_id);
  return due.length;
}

/** Rebuild an SDK investigation whose run received events since it was built (at most once a minute). */
export async function refreshIfStale(workspaceId: string, investigationId: string): Promise<void> {
  const [r] = await (await db()).query<{ run_id: string }>(
    `SELECT run_id FROM ingest_runs WHERE workspace_id = $1 AND investigation_id = $2 AND events_version > built_version
       AND (built_at IS NULL OR built_at < now() - make_interval(secs => $3))`,
    [workspaceId, investigationId, ingestLimits().rebuildMinSeconds],
  );
  if (r) await buildRunInvestigation(workspaceId, r.run_id);
}

export type RunState = "ended" | "in-progress" | "no-end-received";
export interface RunSummary {
  runId: string;
  name: string | null;
  agent: string | null;
  sdk: string | null;
  state: RunState;
  endStatus: string | null;
  events: number;
  /** Sequence numbers below the highest one received that never arrived (approximate when seq numbers repeat). */
  missing: number;
  droppedBySdk: number;
  lateEvents: number;
  conflictingEnds: number;
  firstEventAt: string | null;
  lastEventAt: string | null;
  lastReceivedAt: string;
  investigationId: string | null;
  /** The stored report does not include every received event yet. */
  reportStale: boolean;
}

export async function listRuns(workspaceId: string, limit = 50): Promise<RunSummary[]> {
  const rows = await (await db()).query<RunRow>("SELECT * FROM ingest_runs WHERE workspace_id = $1 ORDER BY last_received_at DESC LIMIT $2", [workspaceId, limit]);
  const staleMs = ingestLimits().staleRunMinutes * 60_000;
  return rows.map((r) => ({
    runId: r.run_id,
    name: r.name,
    agent: r.agent,
    sdk: r.sdk,
    state: r.end_event_id ? "ended" : Date.now() - new Date(r.last_received_at).getTime() > staleMs ? "no-end-received" : "in-progress",
    endStatus: r.end_status,
    events: r.events_count,
    missing: r.max_seq === null ? 0 : Math.max(0, r.max_seq + 1 - r.events_count),
    droppedBySdk: r.end_dropped ?? 0,
    lateEvents: r.late_events,
    conflictingEnds: r.conflicting_ends,
    firstEventAt: iso(r.first_event_at),
    lastEventAt: iso(r.last_event_at),
    lastReceivedAt: iso(r.last_received_at)!,
    investigationId: r.investigation_id,
    reportStale: !!r.investigation_id && r.events_version > r.built_version,
  }));
}
