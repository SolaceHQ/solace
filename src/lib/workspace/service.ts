import "server-only";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret, newId } from "@/lib/security/crypto";
import { fetchEvents, getConversation, listConversations, OpenHandsError, verifyConnection, type AuthHeader, type Connection, type Conversation } from "@/lib/agents/openhands";
import { reconstructConversation } from "@/lib/agents/reconstruct";
import type { AgentReport, Finding, Severity } from "@/lib/agents/types";
import { ingestLimits } from "@/lib/ingest/limits";

/**
 * Workspace data. Every query is scoped to the caller's anonymous workspace id (from its cookie). Nothing here invents data:
 * counts, lists and findings come only from stored records and fetched agent events.
 */

// ---------------- activity ----------------
export type ActivityKind = "agent-connected" | "agent-verified" | "agent-failed" | "agent-removed" | "investigation-created" | "investigation-failed" | "ingest-key-created" | "ingest-key-revoked" | "browser-attached" | "browser-revoked" | "transfer-created";
export interface Activity {
  id: string;
  kind: ActivityKind;
  summary: string;
  agentId: string | null;
  /** The connection's full current name (activity text shortens long names); null once it is removed. */
  agentName: string | null;
  investigationId: string | null;
  at: string;
}

export async function logActivity(workspaceId: string, kind: ActivityKind, summary: string, refs: { agentId?: string; investigationId?: string } = {}) {
  await (await db()).query("INSERT INTO activity (id, workspace_id, agent_id, investigation_id, kind, summary) VALUES ($1, $2, $3, $4, $5, $6)", [newId("act"), workspaceId, refs.agentId ?? null, refs.investigationId ?? null, kind, summary]);
}

export async function listActivity(workspaceId: string, limit = 100): Promise<Activity[]> {
  const rows = await (await db()).query<{ id: string; kind: ActivityKind; summary: string; agent_id: string | null; agent_name: string | null; investigation_id: string | null; at: string | Date }>(
    "SELECT a.*, g.name AS agent_name FROM activity a LEFT JOIN agents g ON g.id = a.agent_id AND g.workspace_id = a.workspace_id WHERE a.workspace_id = $1 ORDER BY a.at DESC LIMIT $2",
    [workspaceId, limit],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, summary: r.summary, agentId: r.agent_id, agentName: r.agent_name, investigationId: r.investigation_id, at: new Date(r.at).toISOString() }));
}

// ---------------- agents ----------------
export type AgentStatus = "connected" | "pending" | "failed";
export interface Agent {
  id: string;
  name: string;
  framework: "openhands";
  baseUrl: string;
  status: AgentStatus;
  statusDetail: string | null;
  account: string | null;
  lastVerifiedAt: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  /** Present when the last verification failed: what went wrong and how to fix it. */
  problem: Troubleshooting | null;
}

type AgentRow = { id: string; name: string; framework: string; base_url: string; secret_enc: string; auth_header: string | null; status: string; status_detail: string | null; status_kind: string | null; account_label: string | null; last_verified_at: string | Date | null; last_activity_at: string | Date | null; created_at: string | Date };
const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
const toAgent = (r: AgentRow): Agent => ({
  id: r.id,
  name: r.name,
  framework: "openhands",
  baseUrl: r.base_url,
  status: r.status as AgentStatus,
  statusDetail: r.status_detail,
  account: r.account_label,
  lastVerifiedAt: iso(r.last_verified_at),
  lastActivityAt: iso(r.last_activity_at),
  createdAt: iso(r.created_at)!,
  problem: r.status === "failed" && r.status_kind && r.status_kind in HELP ? { kind: r.status_kind as Troubleshooting["kind"], detail: r.status_detail ?? "", steps: HELP[r.status_kind as Troubleshooting["kind"]] } : null,
});

export async function listAgents(workspaceId: string): Promise<Agent[]> {
  return (await (await db()).query<AgentRow>("SELECT * FROM agents WHERE workspace_id = $1 ORDER BY created_at", [workspaceId])).map(toAgent);
}

async function agentRow(workspaceId: string, agentId: string): Promise<AgentRow | null> {
  const [r] = await (await db()).query<AgentRow>("SELECT * FROM agents WHERE id = $1 AND workspace_id = $2", [agentId, workspaceId]);
  return r ?? null;
}

export async function getAgent(workspaceId: string, agentId: string): Promise<Agent | null> {
  const r = await agentRow(workspaceId, agentId);
  return r ? toAgent(r) : null;
}

const connectionOf = (r: AgentRow): Connection => ({ baseUrl: r.base_url, apiKey: decryptSecret(r.secret_enc), authHeader: (r.auth_header as AuthHeader | null) ?? null });

/** At most this many agent connections per workspace (abuse limit). */
export const MAX_AGENTS_PER_WORKSPACE = 5;
export class AgentLimitReached extends Error {}

/** A connection name as it appears inside activity text: long names are shortened (the full name stays on the agent). */
export const shortName = (name: string, max = 40) => (name.length > max ? `${name.slice(0, max - 1)}…` : name);

async function assertRoomForAgent(workspaceId: string) {
  const [{ n }] = await (await db()).query<{ n: string | number }>("SELECT count(*) AS n FROM agents WHERE workspace_id = $1", [workspaceId]);
  if (Number(n) >= MAX_AGENTS_PER_WORKSPACE) throw new AgentLimitReached(`A workspace can hold at most ${MAX_AGENTS_PER_WORKSPACE} agent connections. Remove one first.`);
}

/** Whether a workspace can take another connection (checked before contacting OpenHands). */
export async function hasRoomForAgent(workspaceId: string): Promise<boolean> {
  try {
    await assertRoomForAgent(workspaceId);
    return true;
  } catch (e) {
    if (e instanceof AgentLimitReached) return false;
    throw e;
  }
}

/**
 * Store a connection whose key OpenHands has just accepted. This is the only way the connect flow
 * creates a connection: a rejected or unreachable key is never stored. The key is encrypted first.
 */
export async function addVerifiedAgent(
  workspaceId: string,
  input: { name: string; baseUrl: string; apiKey: string; authHeader: AuthHeader; account: string | null },
): Promise<Agent> {
  await assertRoomForAgent(workspaceId);
  const id = newId("agt");
  const [r] = await (await db()).query<AgentRow>(
    "INSERT INTO agents (id, workspace_id, name, framework, base_url, secret_enc, auth_header, status, account_label, last_verified_at) VALUES ($1, $2, $3, 'openhands', $4, $5, $6, 'connected', $7, now()) RETURNING *",
    [id, workspaceId, input.name, input.baseUrl, encryptSecret(input.apiKey), input.authHeader, input.account],
  );
  await logActivity(workspaceId, "agent-connected", `Connected "${shortName(input.name)}" to OpenHands Cloud${input.account ? ` (${input.account})` : ""}`, { agentId: id });
  return toAgent(r);
}

/** Store a new OpenHands connection (pending until verified). The key is encrypted before storage. */
export async function addAgent(workspaceId: string, input: { name: string; baseUrl: string; apiKey: string }): Promise<Agent> {
  await assertRoomForAgent(workspaceId);
  const id = newId("agt");
  const [r] = await (await db()).query<AgentRow>(
    "INSERT INTO agents (id, workspace_id, name, framework, base_url, secret_enc, status, status_detail) VALUES ($1, $2, $3, 'openhands', $4, $5, 'pending', 'Not verified yet.') RETURNING *",
    [id, workspaceId, input.name, input.baseUrl, encryptSecret(input.apiKey)],
  );
  await logActivity(workspaceId, "agent-connected", `Added OpenHands connection "${shortName(input.name)}"`, { agentId: id });
  return toAgent(r);
}

export interface Troubleshooting {
  kind: OpenHandsError["info"]["kind"];
  detail: string;
  steps: string[];
}

const HELP: Record<OpenHandsError["info"]["kind"], string[]> = {
  "invalid-key": ["Create a new key in OpenHands Cloud under Settings > API Keys and paste it exactly; the key is shown only once.", "Check that the key was not revoked.", "If you use a different OpenHands server, check the server URL."],
  unreachable: ["Check the server URL (for OpenHands Cloud: https://app.all-hands.dev).", "Self-hosted servers are not supported yet: Solace must reach the server over the internet."],
  timeout: ["OpenHands may be busy. Try again in a minute."],
  "rate-limited": ["Wait a minute before verifying again."],
  unexpected: ["Check the server URL points to OpenHands Cloud (https://app.all-hands.dev).", "If the problem persists, OpenHands may have changed its API; this integration is experimental."],
};

/** What to tell the user about a failed check, with steps to fix it. */
export const troubleshootingFor = (e: OpenHandsError): Troubleshooting => ({ ...e.info, steps: HELP[e.info.kind] });

/** Verify a stored connection against OpenHands (GET /api/v1/users/me) and record the outcome. */
export async function verifyAgent(workspaceId: string, agentId: string): Promise<{ agent: Agent; problem: Troubleshooting | null }> {
  const r = await agentRow(workspaceId, agentId);
  if (!r) throw new Error("Agent not found.");
  const d = await db();
  try {
    const { authHeader, account } = await verifyConnection({ baseUrl: r.base_url, apiKey: decryptSecret(r.secret_enc) });
    const [u] = await d.query<AgentRow>(
      "UPDATE agents SET status = 'connected', status_detail = NULL, status_kind = NULL, auth_header = $3, account_label = $4, last_verified_at = now() WHERE id = $1 AND workspace_id = $2 RETURNING *",
      [agentId, workspaceId, authHeader, account],
    );
    // Activity records changes, not every check: a repeat success on a working connection logs nothing.
    if (r.status !== "connected") await logActivity(workspaceId, "agent-verified", `Verified OpenHands connection "${shortName(r.name)}"${account ? ` (${account})` : ""}`, { agentId });
    return { agent: toAgent(u), problem: null };
  } catch (e) {
    if (!(e instanceof OpenHandsError)) throw e;
    const [u] = await d.query<AgentRow>("UPDATE agents SET status = 'failed', status_detail = $3, status_kind = $4 WHERE id = $1 AND workspace_id = $2 RETURNING *", [agentId, workspaceId, e.info.detail, e.info.kind]);
    // Likewise, repeating the same failure does not add another entry.
    if (r.status !== "failed" || r.status_detail !== e.info.detail) await logActivity(workspaceId, "agent-failed", `Verification failed for "${shortName(r.name)}": ${e.info.detail}`, { agentId });
    return { agent: toAgent(u), problem: { ...e.info, steps: HELP[e.info.kind] } };
  }
}

export async function removeAgent(workspaceId: string, agentId: string) {
  const r = await agentRow(workspaceId, agentId);
  if (!r) return;
  await (await db()).query("DELETE FROM agents WHERE id = $1 AND workspace_id = $2", [agentId, workspaceId]);
  await logActivity(workspaceId, "agent-removed", `Removed OpenHands connection "${shortName(r.name)}" and its stored key`);
}

export async function agentConversations(workspaceId: string, agentId: string, limit = 20): Promise<Conversation[]> {
  const r = await agentRow(workspaceId, agentId);
  if (!r || r.status !== "connected") throw new Error("This agent is not connected.");
  const list = await listConversations(connectionOf(r), limit);
  const newest = list.map((c) => Date.parse(c.updated_at ?? "")).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (newest) await (await db()).query("UPDATE agents SET last_activity_at = $3 WHERE id = $1 AND workspace_id = $2", [agentId, workspaceId, new Date(newest).toISOString()]);
  return list;
}

// ---------------- investigations ----------------
export type InvestigationStatus = "completed" | "failed";
/** Where an investigation's events came from: an OpenHands connection, or runs sent by a Solace SDK. */
export type InvestigationSource = "openhands" | "sdk" | "openhands-shared";
const sourceOf = (v: string | null | undefined): InvestigationSource => (v === "sdk" || v === "openhands-shared" ? v : "openhands");
/** Who an investigation belongs to, for lists: the connection's name, or the SDK. */
/**
 * SDK reports past their maximum age (SOLACE_SDK_REPORT_RETENTION_DAYS) are never shown, even before
 * housekeeping deletes them (lib/ingest/retention.ts). OpenHands investigations are unaffected.
 */
function visible(alias: string): string {
  const days = Math.max(1, Math.floor(ingestLimits().reportRetentionDays));
  return `(${alias}.source IS DISTINCT FROM 'sdk' OR ${alias}.created_at >= now() - interval '${days} days')`;
}

/** Who ran it: the connected agent's name, or for SDK runs the agent name the run reported (with the source). */
export const sourceLabel = (agentName: string | null, source: InvestigationSource) =>
  source === "sdk" ? (agentName ? `${agentName} (Python SDK)` : "Python SDK") : source === "openhands-shared" ? "Shared OpenHands conversation" : (agentName ?? "Removed agent");
export interface InvestigationSummary {
  id: string;
  name: string;
  source: InvestigationSource;
  agentId: string | null;
  agentName: string | null;
  sourceRef: string;
  status: InvestigationStatus;
  executionStatus: string | null;
  eventsCount: number;
  findingsCount: number;
  maxSeverity: Severity | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Investigation extends InvestigationSummary {
  report: AgentReport | null;
}

type InvRow = { id: string; name: string; source?: string | null; agent_id: string | null; agent_name?: string | null; source_ref: string; status: string; execution_status: string | null; report: AgentReport | string | null; error: string | null; events_count: number; findings_count: number; max_severity: string | null; created_at: string | Date; updated_at: string | Date };
const toSummary = (r: InvRow): InvestigationSummary => ({
  id: r.id,
  name: r.name,
  source: sourceOf(r.source),
  agentId: r.agent_id,
  agentName: r.agent_name ?? null,
  sourceRef: r.source_ref,
  status: r.status as InvestigationStatus,
  executionStatus: r.execution_status,
  eventsCount: r.events_count,
  findingsCount: r.findings_count,
  maxSeverity: (r.max_severity as Severity | null) ?? null,
  error: r.error,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

export async function listInvestigations(workspaceId: string, limit = 200): Promise<InvestigationSummary[]> {
  const rows = await (await db()).query<InvRow>(
    `SELECT i.id, i.name, i.source, i.agent_id, COALESCE(a.name, CASE WHEN i.source = 'sdk' THEN i.report->'conversation'->>'agent' END) AS agent_name, i.source_ref, i.status, i.execution_status, NULL AS report, i.error, i.events_count, i.findings_count, i.max_severity, i.created_at, i.updated_at FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.workspace_id = $1 AND ${visible("i")} ORDER BY i.updated_at DESC LIMIT $2`,
    [workspaceId, limit],
  );
  return rows.map(toSummary);
}

export async function getInvestigation(workspaceId: string, id: string): Promise<Investigation | null> {
  const [r] = await (await db()).query<InvRow>(`SELECT i.*, COALESCE(a.name, CASE WHEN i.source = 'sdk' THEN i.report->'conversation'->>'agent' END) AS agent_name FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.id = $1 AND i.workspace_id = $2 AND ${visible("i")}`, [id, workspaceId]);
  if (!r) return null;
  const report = typeof r.report === "string" ? (JSON.parse(r.report) as AgentReport) : r.report;
  return { ...toSummary(r), report };
}

/** Investigate one OpenHands conversation: fetch its events, reconstruct, store. Failures are stored too. */
export async function investigateConversation(workspaceId: string, agentId: string, conversationId: string): Promise<string> {
  const r = await agentRow(workspaceId, agentId);
  if (!r || r.status !== "connected") throw new Error("This agent is not connected.");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(conversationId)) throw new Error("Invalid conversation id.");
  const id = newId("inv");
  const d = await db();
  const conn = connectionOf(r);
  try {
    const conv = await getConversation(conn, conversationId);
    const { events, truncated } = await fetchEvents(conn, conversationId);
    const report = reconstructConversation(
      {
        id: conversationId,
        title: conv?.title ?? null,
        executionStatus: conv?.execution_status ?? null,
        model: conv?.llm_model ?? null,
        repository: conv?.selected_repository ?? null,
        createdAt: conv?.created_at ?? null,
        updatedAt: conv?.updated_at ?? null,
      },
      events,
      { truncated, fetchedAt: new Date().toISOString() },
    );
    const name = conv?.title?.trim() || `Conversation ${conversationId.slice(0, 8)}`;
    await d.query(
      "INSERT INTO investigations (id, workspace_id, agent_id, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity) VALUES ($1, $2, $3, $4, $5, 'completed', $6, $7, $8, $9, $10)",
      [id, workspaceId, agentId, conversationId, name.slice(0, 200), report.conversation.executionStatus, JSON.stringify(report), report.stats.events, report.findings.length, report.findings[0]?.severity ?? null],
    );
    await logActivity(workspaceId, "investigation-created", `Investigated "${name}": ${report.summary}`, { agentId, investigationId: id });
    return id;
  } catch (e) {
    if (!(e instanceof OpenHandsError)) throw e;
    await d.query("INSERT INTO investigations (id, workspace_id, agent_id, source_ref, name, status, error) VALUES ($1, $2, $3, $4, $5, 'failed', $6)", [id, workspaceId, agentId, conversationId, `Conversation ${conversationId.slice(0, 8)}`, e.info.detail]);
    await logActivity(workspaceId, "investigation-failed", `Could not investigate conversation ${conversationId.slice(0, 8)}: ${e.info.detail}`, { agentId, investigationId: id });
    return id;
  }
}

// ---------------- publicly shared OpenHands conversations ----------------
/**
 * Limits on importing shared conversations (each import makes up to ~7 requests to OpenHands Cloud).
 * Stored rows are counted, so the limits hold across server instances and restarts.
 */
export const sharedImportLimits = () => ({
  perWorkspacePerDay: Math.max(1, Number(process.env.SOLACE_SHARED_IMPORTS_PER_WORKSPACE_DAY) || 30),
  globalPerDay: Math.max(1, Number(process.env.SOLACE_SHARED_IMPORTS_PER_DAY) || 500),
});

/** Shared-conversation investigations created in the last 24 hours (in one workspace, or everywhere). */
export async function sharedImportsToday(workspaceId: string | null): Promise<number> {
  const [r] = await (await db()).query<{ n: string | number }>(
    `SELECT count(*) AS n FROM investigations WHERE source = 'openhands-shared' AND created_at >= now() - interval '1 day'${workspaceId ? " AND workspace_id = $1" : ""}`,
    workspaceId ? [workspaceId] : [],
  );
  return Number(r?.n ?? 0);
}

/** Store a shared-conversation report (already redacted) as an investigation with no connected agent. */
export async function storeSharedInvestigation(workspaceId: string, conversationId: string, name: string, report: AgentReport): Promise<string> {
  const id = newId("inv");
  await (await db()).query(
    "INSERT INTO investigations (id, workspace_id, agent_id, source, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity) VALUES ($1, $2, NULL, 'openhands-shared', $3, $4, 'completed', NULL, $5, $6, $7, $8)",
    [id, workspaceId, conversationId, name, JSON.stringify(report), report.stats.events, report.findings.length, report.findings[0]?.severity ?? null],
  );
  await logActivity(workspaceId, "investigation-created", `Investigated shared OpenHands conversation "${name}": ${report.summary}`, { investigationId: id });
  return id;
}

// ---------------- overview and signals ----------------
export interface Signal {
  investigationId: string;
  investigationName: string;
  agentName: string | null;
  source: InvestigationSource;
  finding: Finding;
  at: string;
}

const SEV: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Signals are findings from stored investigations, most severe and most recent first. */
export async function listSignals(workspaceId: string, limit = 100): Promise<Signal[]> {
  const rows = await (await db()).query<InvRow>(
    `SELECT i.*, COALESCE(a.name, CASE WHEN i.source = 'sdk' THEN i.report->'conversation'->>'agent' END) AS agent_name FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.workspace_id = $1 AND i.findings_count > 0 AND ${visible("i")} ORDER BY i.updated_at DESC LIMIT 200`,
    [workspaceId],
  );
  const out: Signal[] = [];
  for (const r of rows) {
    const report = typeof r.report === "string" ? (JSON.parse(r.report) as AgentReport) : r.report;
    for (const f of report?.findings ?? []) out.push({ investigationId: r.id, investigationName: r.name, agentName: r.agent_name ?? null, source: sourceOf(r.source), finding: f, at: iso(r.updated_at)! });
  }
  return out.sort((a, b) => SEV[a.finding.severity] - SEV[b.finding.severity] || b.at.localeCompare(a.at)).slice(0, limit);
}

export interface Overview {
  /** OpenHands connections plus SDK agents. */
  agentsObserved: number;
  /** Connected and verified OpenHands agents. */
  openhandsAgents: number;
  /**
   * Distinct agents that sent SDK runs still within raw-data retention: by the agent name a run
   * reported, and runs without one count once per ingestion key.
   */
  sdkAgents: number;
  investigations: number;
  eventsReconstructed: number;
  flaggedExecutions: number;
}

export async function overviewMetrics(workspaceId: string): Promise<Overview> {
  const d = await db();
  const [a] = await d.query<{ n: string | number }>("SELECT count(*) AS n FROM agents WHERE workspace_id = $1 AND status = 'connected'", [workspaceId]);
  const [s] = await d.query<{ n: string | number }>(
    "SELECT count(DISTINCT CASE WHEN agent IS NOT NULL THEN 'agent:' || agent ELSE 'key:' || COALESCE(key_id, '') END) AS n FROM ingest_runs WHERE workspace_id = $1",
    [workspaceId],
  );
  const [i] = await d.query<{ n: string | number; e: string | number | null; f: string | number }>(
    `SELECT count(*) AS n, coalesce(sum(events_count), 0) AS e, count(*) FILTER (WHERE max_severity IN ('high', 'medium')) AS f FROM investigations WHERE workspace_id = $1 AND status = 'completed' AND ${visible("investigations")}`,
    [workspaceId],
  );
  const openhandsAgents = Number(a.n), sdkAgents = Number(s.n);
  return { agentsObserved: openhandsAgents + sdkAgents, openhandsAgents, sdkAgents, investigations: Number(i.n), eventsReconstructed: Number(i.e ?? 0), flaggedExecutions: Number(i.f) };
}

export interface AgentStats {
  executions: number;
  failures: number;
  anomalies: number;
  lastInvestigatedAt: string | null;
}

/** Per-agent totals over stored investigations: executions investigated, failed tool calls, findings. */
export async function agentStats(workspaceId: string): Promise<Map<string, AgentStats>> {
  const rows = await (await db()).query<{ agent_id: string; n: string | number; failures: string | number | null; anomalies: string | number | null; last: string | Date | null }>(
    `SELECT agent_id, count(*) AS n,
            coalesce(sum((report->'stats'->>'failures')::int), 0) AS failures,
            coalesce(sum(findings_count), 0) AS anomalies,
            max(updated_at) AS last
       FROM investigations WHERE workspace_id = $1 AND status = 'completed' AND agent_id IS NOT NULL GROUP BY agent_id`,
    [workspaceId],
  );
  return new Map(rows.map((r) => [r.agent_id, { executions: Number(r.n), failures: Number(r.failures ?? 0), anomalies: Number(r.anomalies ?? 0), lastInvestigatedAt: iso(r.last) }]));
}
