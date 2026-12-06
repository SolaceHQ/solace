import "server-only";
import { db, lockFor } from "@/lib/db";
import { newId } from "@/lib/security/crypto";
import { reconstructRun } from "@/lib/ingest/runs";
import type { AgentReport } from "@/lib/agents/types";
import type { AgentCase } from "./model";
import { caseRetentionFor, FREE_CASE_RETENTION_HOURS, NOT_EXPIRED } from "./caseRetention";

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
  /** When the case is deleted; null = kept until deleted. */
  expiresAt: string | null;
  retention: string;
}

/**
 * Store a case within the limits and give it its retention. The checks and the insert happen in one
 * transaction under one lock, so concurrent saves are counted one after another and cannot pass a
 * limit together. Nothing is written when a limit refuses the case. Under the same lock, cases whose
 * retention has already ended are deleted (in any workspace: they are invisible and uncounted already),
 * so expired data never occupies the space the limits allow.
 */
export async function saveCase(workspaceId: string, c: AgentCase): Promise<{ id: string; expiresAt: string | null }> {
  const lim = caseLimits();
  const json = JSON.stringify(c);
  const bytes = Buffer.byteLength(json);
  if (bytes > lim.maxCaseBytes)
    throw new CaseTooLarge(`This investigation is too large to store (${mb(bytes)} MB; the limit is ${mb(lim.maxCaseBytes)} MB). Upload a smaller record, for example one trace or fewer spans.`);
  const retention = await caseRetentionFor(workspaceId);
  const id = newId("case");
  let expiresAt: string | null = null;
  await (await db()).transaction(async (tx) => {
    // One lock for every case save: the global total and each workspace's total are read and changed under it.
    await lockFor(tx, "agent-cases");
    await tx.query("DELETE FROM agent_cases WHERE id IN (SELECT id FROM agent_cases WHERE expires_at <= now() LIMIT 500)");
    const [w] = await tx.query<{ n: number | string; b: number | string | null; next: string | Date | null }>(
      `SELECT count(*) AS n, COALESCE(sum(bytes), 0) AS b, min(expires_at) AS next FROM agent_cases WHERE workspace_id = $1 AND ${NOT_EXPIRED()}`,
      [workspaceId],
    );
    if (Number(w.n) + 1 > MAX_CASES_PER_WORKSPACE || Number(w.b ?? 0) + bytes > lim.workspaceMaxBytes) {
      const when = w.next ? ` The earliest one is deleted at ${utc(w.next)}; you can save a new investigation after that.` : "";
      throw new WorkspaceCasesFull(
        `This workspace already holds as many saved investigations as it can (${MAX_CASES_PER_WORKSPACE} investigations or ${mb(lim.workspaceMaxBytes)} MB), so this one was not saved. Saved investigations are deleted ${FREE_CASE_RETENTION_HOURS} hours after they are created.${when}`,
      );
    }
    const [g] = await tx.query<{ b: number | string | null }>(`SELECT COALESCE(sum(bytes), 0) AS b FROM agent_cases WHERE ${NOT_EXPIRED()}`);
    if (Number(g.b ?? 0) + bytes > lim.globalMaxBytes)
      throw new CaseStorageFull(
        `Solace's shared storage for saved investigations is full right now, so this investigation was not saved. Saved investigations are deleted ${FREE_CASE_RETENTION_HOURS} hours after they are created, so space frees up; try again later.`,
      );
    const [row] = await tx.query<{ expires_at: string | Date | null }>(
      `INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes, retention, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::int IS NULL THEN NULL ELSE now() + $9::int * interval '1 hour' END)
       RETURNING expires_at`,
      [id, workspaceId, c.subject.label.slice(0, 200), c.subject.kind, c.summary.slice(0, 1000), json, bytes, retention.tier, retention.hours],
    );
    expiresAt = row.expires_at ? new Date(row.expires_at).toISOString() : null;
  });
  return { id, expiresAt };
}

const mb = (n: number) => (Math.ceil(n / 100_000) / 10).toString();
const utc = (d: string | Date) => `${new Date(d).toISOString().slice(0, 16).replace("T", " ")} UTC`;

type Row = { id: string; subject: string; kind: string; summary: string; created_at: string | Date; expires_at: string | Date | null; retention: string | null };
const toSummary = (r: Row): CaseSummary => ({
  id: r.id,
  subject: r.subject,
  kind: r.kind,
  summary: r.summary,
  createdAt: new Date(r.created_at).toISOString(),
  expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
  retention: r.retention ?? "free",
});

/** A case of this workspace that has not expired; null otherwise (expired, another workspace's, or unknown). */
export async function getCase(workspaceId: string, id: string): Promise<(CaseSummary & { report: AgentCase }) | null> {
  const [r] = await (await db()).query<Row & { report: AgentCase | string }>(`SELECT * FROM agent_cases WHERE id = $1 AND workspace_id = $2 AND ${NOT_EXPIRED()}`, [id, workspaceId]);
  if (!r) return null;
  return { ...toSummary(r), report: typeof r.report === "string" ? (JSON.parse(r.report) as AgentCase) : r.report };
}

export async function listCases(workspaceId: string, limit = MAX_CASES_PER_WORKSPACE): Promise<CaseSummary[]> {
  const rows = await (await db()).query<Row>(
    `SELECT id, subject, kind, summary, created_at, expires_at, retention FROM agent_cases WHERE workspace_id = $1 AND ${NOT_EXPIRED()} ORDER BY created_at DESC, id DESC LIMIT $2`,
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
