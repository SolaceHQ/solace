import "server-only";
import { db, lockFor } from "@/lib/db";
import { newId } from "@/lib/security/crypto";
import { reconstructRun } from "@/lib/ingest/runs";
import type { AgentReport } from "@/lib/agents/types";
import type { AgentCase } from "./model";

/** Cases kept per workspace; older ones are deleted when a new one is saved. */
export const MAX_CASES_PER_WORKSPACE = 50;

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

/**
 * Storage limits for saved cases, like the ingestion limits (lib/ingest/limits.ts): conservative
 * defaults sized for a free Neon database, each overridable with an environment variable. A case's
 * size is its stored JSON in bytes. Typical cases measure 12 to 16 KB.
 */
export function caseLimits() {
  return {
    /** One case. A larger one is refused. */
    maxCaseBytes: num("SOLACE_CASE_MAX_BYTES", 1_000_000),
    /** All cases of one workspace. A new case first replaces the workspace's oldest ones, as the 50-case limit does. */
    workspaceMaxBytes: num("SOLACE_CASES_WORKSPACE_BYTES", 5_000_000),
    /** All cases of all workspaces. When a new case would exceed it, the case is refused. */
    globalMaxBytes: num("SOLACE_CASES_GLOBAL_BYTES", 50_000_000),
  };
}

export class CaseTooLarge extends Error {}
/** The service-wide storage for saved cases is full. */
export class CaseStorageFull extends Error {}

export interface CaseSummary {
  id: string;
  subject: string;
  kind: string;
  summary: string;
  createdAt: string;
}

/**
 * Store a case within the limits. The size checks, the removal of the workspace's oldest cases and the
 * insert happen in one transaction under one lock, so concurrent saves are counted one after another
 * and cannot pass a limit together. Nothing is written when a limit refuses the case.
 */
export async function saveCase(workspaceId: string, c: AgentCase): Promise<string> {
  const lim = caseLimits();
  const json = JSON.stringify(c);
  const bytes = Buffer.byteLength(json);
  if (bytes > lim.maxCaseBytes)
    throw new CaseTooLarge(`This investigation is too large to store (${mb(bytes)} MB; the limit is ${mb(lim.maxCaseBytes)} MB). Upload a smaller record, for example one trace or fewer spans.`);
  const id = newId("case");
  await (await db()).transaction(async (tx) => {
    // One lock for every case save: the global total and each workspace's total are read and changed under it.
    await lockFor(tx, "agent-cases");
    const rows = await tx.query<{ id: string; bytes: number | string }>("SELECT id, bytes FROM agent_cases WHERE workspace_id = $1 ORDER BY created_at DESC, id DESC", [workspaceId]);
    // Keep the newest cases that still fit beside the new one; the rest (the oldest) are removed.
    let kept = 0;
    let keptBytes = 0;
    const drop: string[] = [];
    for (const r of rows) {
      if (drop.length || kept + 1 >= MAX_CASES_PER_WORKSPACE || keptBytes + Number(r.bytes) + bytes > lim.workspaceMaxBytes) drop.push(r.id);
      else {
        kept++;
        keptBytes += Number(r.bytes);
      }
    }
    const [g] = await tx.query<{ b: number | string | null }>("SELECT COALESCE(sum(bytes), 0) AS b FROM agent_cases WHERE workspace_id <> $1", [workspaceId]);
    if (Number(g.b ?? 0) + keptBytes + bytes > lim.globalMaxBytes)
      throw new CaseStorageFull("Solace's storage for saved investigations is full right now, so this investigation was not saved. Try again later.");
    if (drop.length) await tx.query("DELETE FROM agent_cases WHERE workspace_id = $1 AND id = ANY($2::text[])", [workspaceId, drop]);
    await tx.query("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, workspaceId, c.subject.label.slice(0, 200), c.subject.kind, c.summary.slice(0, 1000), json, bytes]);
  });
  return id;
}

const mb = (n: number) => (Math.ceil(n / 100_000) / 10).toString();

export async function getCase(workspaceId: string, id: string): Promise<(CaseSummary & { report: AgentCase }) | null> {
  const [r] = await (await db()).query<{ id: string; subject: string; kind: string; summary: string; report: AgentCase | string; created_at: string | Date }>(
    "SELECT * FROM agent_cases WHERE id = $1 AND workspace_id = $2",
    [id, workspaceId],
  );
  if (!r) return null;
  return { id: r.id, subject: r.subject, kind: r.kind, summary: r.summary, createdAt: new Date(r.created_at).toISOString(), report: typeof r.report === "string" ? (JSON.parse(r.report) as AgentCase) : r.report };
}

export async function listCases(workspaceId: string, limit = 50): Promise<CaseSummary[]> {
  const rows = await (await db()).query<{ id: string; subject: string; kind: string; summary: string; created_at: string | Date }>(
    "SELECT id, subject, kind, summary, created_at FROM agent_cases WHERE workspace_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
    [workspaceId, limit],
  );
  return rows.map((r) => ({ id: r.id, subject: r.subject, kind: r.kind, summary: r.summary, createdAt: new Date(r.created_at).toISOString() }));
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
