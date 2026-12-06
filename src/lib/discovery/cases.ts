import "server-only";
import { db, lockFor } from "@/lib/db";
import { newId } from "@/lib/security/crypto";
import { reconstructRun } from "@/lib/ingest/runs";
import type { AgentReport } from "@/lib/agents/types";
import type { AgentCase } from "./model";
import { caseRetentionFor, NOT_EXPIRED } from "./caseRetention";

/** Cases a workspace may hold at once (not yet expired). A new case beyond it is refused. */
export const MAX_CASES_PER_WORKSPACE = 50;

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

/**
 * Storage limits for saved cases, like the ingestion limits (lib/ingest/limits.ts): conservative
 * defaults sized for a free Neon database, each overridable with an environment variable. A case's
 * size is its stored JSON in bytes. Typical cases measure 12 to 16 KB. Only cases that have not
 * expired count (lib/discovery/caseRetention.ts); nothing is deleted to make room for a new case.
 */
export function caseLimits() {
  return {
    /** One case. A larger one is refused. */
    maxCaseBytes: num("SOLACE_CASE_MAX_BYTES", 1_000_000),
    /** All live cases of one workspace. A new case that would exceed it is refused. */
    workspaceMaxBytes: num("SOLACE_CASES_WORKSPACE_BYTES", 5_000_000),
    /** All live cases of all workspaces. A new case that would exceed it is refused. */
    globalMaxBytes: num("SOLACE_CASES_GLOBAL_BYTES", 50_000_000),
  };
}

export class CaseTooLarge extends Error {}
/** The service-wide storage for saved cases is full. */
export class CaseStorageFull extends Error {}
/** This workspace holds as many cases (or bytes of them) as it may. */
export class WorkspaceCasesFull extends Error {}

export interface CaseSummary {
  id: string;
  subject: string;
  kind: string;
  summary: string;
  createdAt: string;
  /** When the investigation completed: the start of its retention window. */
  completedAt: string;
  /** When the case is deleted (completedAt + the tier's hours). Always set and bounded. */
  expiresAt: string;
  retention: string;
}

/**
 * Store a completed investigation's case within the limits and give it its retention: it expires the
 * tier's hours after `completedAt` (the moment the investigation completed; a future value is clamped
 * to now, so it can never lengthen retention). The checks and the insert happen in one
 * transaction under one lock, so concurrent saves are counted one after another and cannot pass a
 * limit together. Nothing is written when a limit refuses the case. Under the same lock, cases whose
 * retention has already ended are deleted (in any workspace: they are invisible and uncounted already),
 * so expired data never occupies the space the limits allow.
 */
export async function saveCase(workspaceId: string, c: AgentCase, completedAt: Date): Promise<{ id: string; completedAt: string; expiresAt: string }> {
  const lim = caseLimits();
  const json = JSON.stringify(c);
  const bytes = Buffer.byteLength(json);
  if (bytes > lim.maxCaseBytes)
    throw new CaseTooLarge(`This investigation is too large to store (${mb(bytes)} MB; the limit is ${mb(lim.maxCaseBytes)} MB). Upload a smaller record, for example one trace or fewer spans.`);
  const retention = await caseRetentionFor(workspaceId);
  const id = newId("case");
  let saved = { completedAt: "", expiresAt: "" };
  await (await db()).transaction(async (tx) => {
    // One lock for every case save: the global total and each workspace's total are read and changed under it.
    await lockFor(tx, "agent-cases");
    await tx.query("DELETE FROM agent_cases WHERE id IN (SELECT id FROM agent_cases WHERE expires_at <= now() LIMIT 500)");
    const [w] = await tx.query<{ n: number | string; b: number | string | null; next: number | string | null }>(
      `SELECT count(*) AS n, COALESCE(sum(bytes), 0) AS b, EXTRACT(EPOCH FROM min(expires_at) - now()) AS next FROM agent_cases WHERE workspace_id = $1 AND ${NOT_EXPIRED()}`,
      [workspaceId],
    );
    if (Number(w.n) + 1 > MAX_CASES_PER_WORKSPACE || Number(w.b ?? 0) + bytes > lim.workspaceMaxBytes) {
      const when = w.next !== null ? ` The earliest one is deleted in ${remainingText(Number(w.next) * 1000)}; you can save a new investigation after that.` : "";
      throw new WorkspaceCasesFull(
        `This workspace already holds as many saved investigations as it can (${MAX_CASES_PER_WORKSPACE} investigations or ${mb(lim.workspaceMaxBytes)} MB), so this one was not saved. Saved investigations are deleted ${retention.hours} hours after they complete.${when}`,
      );
    }
    const [g] = await tx.query<{ b: number | string | null }>(`SELECT COALESCE(sum(bytes), 0) AS b FROM agent_cases WHERE ${NOT_EXPIRED()}`);
    if (Number(g.b ?? 0) + bytes > lim.globalMaxBytes)
      throw new CaseStorageFull(
        `Solace's shared storage for saved investigations is full right now, so this investigation was not saved. Saved investigations are deleted ${retention.hours} hours after they complete, so space frees up; try again later.`,
      );
    const [row] = await tx.query<{ completed_at: string | Date; expires_at: string | Date }>(
      `INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes, retention, completed_at, expires_at)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, t.c, t.c + $9::int * interval '1 hour' FROM (SELECT LEAST($10::timestamptz, now()) AS c) t
       RETURNING completed_at, expires_at`,
      [id, workspaceId, c.subject.label.slice(0, 200), c.subject.kind, c.summary.slice(0, 1000), json, bytes, retention.tier, retention.hours, completedAt.toISOString()],
    );
    saved = { completedAt: new Date(row.completed_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString() };
  });
  return { id, ...saved };
}

const mb = (n: number) => (Math.ceil(n / 100_000) / 10).toString();
/** "5 h 03 min" style; "less than a minute" under 60 s. */
const remainingText = (ms: number) => {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "less than a minute";
  const h = Math.floor(min / 60);
  return h ? `${h} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`;
};

type Row = { id: string; subject: string; kind: string; summary: string; created_at: string | Date; completed_at: string | Date; expires_at: string | Date; retention: string };
const toSummary = (r: Row): CaseSummary => ({
  id: r.id,
  subject: r.subject,
  kind: r.kind,
  summary: r.summary,
  createdAt: new Date(r.created_at).toISOString(),
  completedAt: new Date(r.completed_at).toISOString(),
  expiresAt: new Date(r.expires_at).toISOString(),
  retention: r.retention,
});

/** A case of this workspace that has not expired; null otherwise (expired, another workspace's, or unknown). */
export async function getCase(workspaceId: string, id: string): Promise<(CaseSummary & { report: AgentCase }) | null> {
  const [r] = await (await db()).query<Row & { report: AgentCase | string }>(`SELECT * FROM agent_cases WHERE id = $1 AND workspace_id = $2 AND ${NOT_EXPIRED()}`, [id, workspaceId]);
  if (!r) return null;
  return { ...toSummary(r), report: typeof r.report === "string" ? (JSON.parse(r.report) as AgentCase) : r.report };
}

export async function listCases(workspaceId: string, limit = MAX_CASES_PER_WORKSPACE): Promise<CaseSummary[]> {
  const rows = await (await db()).query<Row>(
    `SELECT id, subject, kind, summary, created_at, completed_at, expires_at, retention FROM agent_cases WHERE workspace_id = $1 AND ${NOT_EXPIRED()} ORDER BY created_at DESC, id DESC LIMIT $2`,
    [workspaceId, limit],
  );
  return rows.map(toSummary);
}

/** Executions already in this workspace with this reference: an SDK run, or a stored OpenHands investigation. */
export async function workspaceRuns(workspaceId: string, ref: string): Promise<{ source: string; report: AgentReport; ref: string }[]> {
  const out: { source: string; report: AgentReport; ref: string }[] = [];
  const sdk = await reconstructRun(workspaceId, ref);
  if (sdk) out.push({ source: "solace-sdk", report: sdk.report, ref });
  const rows = await (await db()).query<{ report: AgentReport | string | null }>(
    "SELECT report FROM investigations WHERE workspace_id = $1 AND source_ref = $2 AND source IS DISTINCT FROM 'sdk' AND status = 'completed' ORDER BY updated_at DESC LIMIT 1",
    [workspaceId, ref],
  );
  for (const r of rows) if (r.report) out.push({ source: "openhands", report: typeof r.report === "string" ? (JSON.parse(r.report) as AgentReport) : r.report, ref });
  return out;
}
