import "server-only";
import { db } from "@/lib/db";
import { newId } from "@/lib/security/crypto";
import { reconstructRun } from "@/lib/ingest/runs";
import type { AgentReport } from "@/lib/agents/types";
import type { AgentCase } from "./model";

/** Cases kept per workspace; older ones are deleted when a new one is saved. */
export const MAX_CASES_PER_WORKSPACE = 50;
/** A case larger than this is not stored. */
export const MAX_CASE_BYTES = 3_000_000;

export class CaseTooLarge extends Error {}

export interface CaseSummary {
  id: string;
  subject: string;
  kind: string;
  summary: string;
  createdAt: string;
}

export async function saveCase(workspaceId: string, c: AgentCase): Promise<string> {
  const json = JSON.stringify(c);
  if (json.length > MAX_CASE_BYTES) throw new CaseTooLarge("This investigation is too large to store.");
  const id = newId("case");
  const d = await db();
  await d.query("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report) VALUES ($1, $2, $3, $4, $5, $6)", [id, workspaceId, c.subject.label.slice(0, 200), c.subject.kind, c.summary.slice(0, 1000), json]);
  await d.query(
    "DELETE FROM agent_cases WHERE workspace_id = $1 AND id NOT IN (SELECT id FROM agent_cases WHERE workspace_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2)",
    [workspaceId, MAX_CASES_PER_WORKSPACE],
  );
  return id;
}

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
