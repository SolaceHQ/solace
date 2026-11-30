import "server-only";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret, newId } from "@/lib/auth/crypto";
import { fetchEvents, getConversation, listConversations, OpenHandsError, verifyConnection, type AuthHeader, type Connection, type Conversation } from "@/lib/agents/openhands";
import { reconstructConversation } from "@/lib/agents/reconstruct";
import type { AgentReport, Finding, Severity } from "@/lib/agents/types";

/**
 * Workspace data. Every query is scoped to the signed-in user's id. Nothing here invents data:
 * counts, lists and findings come only from stored records and fetched agent events.
 */

// ---------------- onboarding ----------------
export const ONBOARDING_STEPS = ["welcome", "connect", "verify", "investigate", "done"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export async function onboardingStep(userId: string): Promise<OnboardingStep> {
  const [r] = await (await db()).query<{ step: string }>("SELECT step FROM onboarding WHERE user_id = $1", [userId]);
  return (ONBOARDING_STEPS as readonly string[]).includes(r?.step ?? "") ? (r!.step as OnboardingStep) : "welcome";
}

export async function setOnboardingStep(userId: string, step: OnboardingStep) {
  await (await db()).query("INSERT INTO onboarding (user_id, step, updated_at) VALUES ($1, $2, now()) ON CONFLICT (user_id) DO UPDATE SET step = $2, updated_at = now()", [userId, step]);
}

// ---------------- activity ----------------
export type ActivityKind = "account-created" | "agent-connected" | "agent-verified" | "agent-failed" | "agent-removed" | "investigation-created" | "investigation-failed";
export interface Activity {
  id: string;
  kind: ActivityKind;
  summary: string;
  agentId: string | null;
  investigationId: string | null;
  at: string;
}

export async function logActivity(userId: string, kind: ActivityKind, summary: string, refs: { agentId?: string; investigationId?: string } = {}) {
  await (await db()).query("INSERT INTO activity (id, user_id, agent_id, investigation_id, kind, summary) VALUES ($1, $2, $3, $4, $5, $6)", [newId("act"), userId, refs.agentId ?? null, refs.investigationId ?? null, kind, summary]);
}

export async function listActivity(userId: string, limit = 100): Promise<Activity[]> {
  const rows = await (await db()).query<{ id: string; kind: ActivityKind; summary: string; agent_id: string | null; investigation_id: string | null; at: string | Date }>(
    "SELECT * FROM activity WHERE user_id = $1 ORDER BY at DESC LIMIT $2",
    [userId, limit],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, summary: r.summary, agentId: r.agent_id, investigationId: r.investigation_id, at: new Date(r.at).toISOString() }));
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

export async function listAgents(userId: string): Promise<Agent[]> {
  return (await (await db()).query<AgentRow>("SELECT * FROM agents WHERE user_id = $1 ORDER BY created_at", [userId])).map(toAgent);
}

async function agentRow(userId: string, agentId: string): Promise<AgentRow | null> {
  const [r] = await (await db()).query<AgentRow>("SELECT * FROM agents WHERE id = $1 AND user_id = $2", [agentId, userId]);
  return r ?? null;
}

export async function getAgent(userId: string, agentId: string): Promise<Agent | null> {
  const r = await agentRow(userId, agentId);
  return r ? toAgent(r) : null;
}

const connectionOf = (r: AgentRow): Connection => ({ baseUrl: r.base_url, apiKey: decryptSecret(r.secret_enc), authHeader: (r.auth_header as AuthHeader | null) ?? null });

/** Store a new OpenHands connection (pending until verified). The key is encrypted before storage. */
export async function addAgent(userId: string, input: { name: string; baseUrl: string; apiKey: string }): Promise<Agent> {
  const id = newId("agt");
  const [r] = await (await db()).query<AgentRow>(
    "INSERT INTO agents (id, user_id, name, framework, base_url, secret_enc, status, status_detail) VALUES ($1, $2, $3, 'openhands', $4, $5, 'pending', 'Not verified yet.') RETURNING *",
    [id, userId, input.name, input.baseUrl, encryptSecret(input.apiKey)],
  );
  await logActivity(userId, "agent-connected", `Added OpenHands connection "${input.name}"`, { agentId: id });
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

/** Verify a stored connection against OpenHands (GET /api/v1/users/me) and record the outcome. */
export async function verifyAgent(userId: string, agentId: string): Promise<{ agent: Agent; problem: Troubleshooting | null }> {
  const r = await agentRow(userId, agentId);
  if (!r) throw new Error("Agent not found.");
  const d = await db();
  try {
    const { authHeader, account } = await verifyConnection({ baseUrl: r.base_url, apiKey: decryptSecret(r.secret_enc) });
    const [u] = await d.query<AgentRow>(
      "UPDATE agents SET status = 'connected', status_detail = NULL, status_kind = NULL, auth_header = $3, account_label = $4, last_verified_at = now() WHERE id = $1 AND user_id = $2 RETURNING *",
      [agentId, userId, authHeader, account],
    );
    await logActivity(userId, "agent-verified", `Verified OpenHands connection "${r.name}"${account ? ` (${account})` : ""}`, { agentId });
    return { agent: toAgent(u), problem: null };
  } catch (e) {
    if (!(e instanceof OpenHandsError)) throw e;
    const [u] = await d.query<AgentRow>("UPDATE agents SET status = 'failed', status_detail = $3, status_kind = $4 WHERE id = $1 AND user_id = $2 RETURNING *", [agentId, userId, e.info.detail, e.info.kind]);
    await logActivity(userId, "agent-failed", `Verification failed for "${r.name}": ${e.info.detail}`, { agentId });
    return { agent: toAgent(u), problem: { ...e.info, steps: HELP[e.info.kind] } };
  }
}

export async function removeAgent(userId: string, agentId: string) {
  const r = await agentRow(userId, agentId);
  if (!r) return;
  await (await db()).query("DELETE FROM agents WHERE id = $1 AND user_id = $2", [agentId, userId]);
  await logActivity(userId, "agent-removed", `Removed OpenHands connection "${r.name}" and its stored key`);
}

export async function agentConversations(userId: string, agentId: string, limit = 20): Promise<Conversation[]> {
  const r = await agentRow(userId, agentId);
  if (!r || r.status !== "connected") throw new Error("This agent is not connected.");
  const list = await listConversations(connectionOf(r), limit);
  const newest = list.map((c) => Date.parse(c.updated_at ?? "")).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (newest) await (await db()).query("UPDATE agents SET last_activity_at = $3 WHERE id = $1 AND user_id = $2", [agentId, userId, new Date(newest).toISOString()]);
  return list;
}

// ---------------- investigations ----------------
export type InvestigationStatus = "completed" | "failed";
export interface InvestigationSummary {
  id: string;
  name: string;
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

type InvRow = { id: string; name: string; agent_id: string | null; agent_name?: string | null; source_ref: string; status: string; execution_status: string | null; report: AgentReport | string | null; error: string | null; events_count: number; findings_count: number; max_severity: string | null; created_at: string | Date; updated_at: string | Date };
const toSummary = (r: InvRow): InvestigationSummary => ({
  id: r.id,
  name: r.name,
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

export async function listInvestigations(userId: string, limit = 200): Promise<InvestigationSummary[]> {
  const rows = await (await db()).query<InvRow>(
    "SELECT i.id, i.name, i.agent_id, a.name AS agent_name, i.source_ref, i.status, i.execution_status, NULL AS report, i.error, i.events_count, i.findings_count, i.max_severity, i.created_at, i.updated_at FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.user_id = $1 ORDER BY i.updated_at DESC LIMIT $2",
    [userId, limit],
  );
  return rows.map(toSummary);
}

export async function getInvestigation(userId: string, id: string): Promise<Investigation | null> {
  const [r] = await (await db()).query<InvRow>("SELECT i.*, a.name AS agent_name FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.id = $1 AND i.user_id = $2", [id, userId]);
  if (!r) return null;
  const report = typeof r.report === "string" ? (JSON.parse(r.report) as AgentReport) : r.report;
  return { ...toSummary(r), report };
}

/** Investigate one OpenHands conversation: fetch its events, reconstruct, store. Failures are stored too. */
export async function investigateConversation(userId: string, agentId: string, conversationId: string): Promise<string> {
  const r = await agentRow(userId, agentId);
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
      "INSERT INTO investigations (id, user_id, agent_id, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity) VALUES ($1, $2, $3, $4, $5, 'completed', $6, $7, $8, $9, $10)",
      [id, userId, agentId, conversationId, name.slice(0, 200), report.conversation.executionStatus, JSON.stringify(report), report.stats.events, report.findings.length, report.findings[0]?.severity ?? null],
    );
    await logActivity(userId, "investigation-created", `Investigated "${name}": ${report.summary}`, { agentId, investigationId: id });
    return id;
  } catch (e) {
    if (!(e instanceof OpenHandsError)) throw e;
    await d.query("INSERT INTO investigations (id, user_id, agent_id, source_ref, name, status, error) VALUES ($1, $2, $3, $4, $5, 'failed', $6)", [id, userId, agentId, conversationId, `Conversation ${conversationId.slice(0, 8)}`, e.info.detail]);
    await logActivity(userId, "investigation-failed", `Could not investigate conversation ${conversationId.slice(0, 8)}: ${e.info.detail}`, { agentId, investigationId: id });
    return id;
  }
}

// ---------------- overview and signals ----------------
export interface Signal {
  investigationId: string;
  investigationName: string;
  agentName: string | null;
  finding: Finding;
  at: string;
}

const SEV: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Signals are findings from stored investigations, most severe and most recent first. */
export async function listSignals(userId: string, limit = 100): Promise<Signal[]> {
  const rows = await (await db()).query<InvRow>(
    "SELECT i.*, a.name AS agent_name FROM investigations i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.user_id = $1 AND i.findings_count > 0 ORDER BY i.updated_at DESC LIMIT 200",
    [userId],
  );
  const out: Signal[] = [];
  for (const r of rows) {
    const report = typeof r.report === "string" ? (JSON.parse(r.report) as AgentReport) : r.report;
    for (const f of report?.findings ?? []) out.push({ investigationId: r.id, investigationName: r.name, agentName: r.agent_name ?? null, finding: f, at: iso(r.updated_at)! });
  }
  return out.sort((a, b) => SEV[a.finding.severity] - SEV[b.finding.severity] || b.at.localeCompare(a.at)).slice(0, limit);
}

export interface Overview {
  agentsObserved: number;
  investigations: number;
  eventsReconstructed: number;
  flaggedExecutions: number;
}

export async function overviewMetrics(userId: string): Promise<Overview> {
  const d = await db();
  const [a] = await d.query<{ n: string | number }>("SELECT count(*) AS n FROM agents WHERE user_id = $1 AND status = 'connected'", [userId]);
  const [i] = await d.query<{ n: string | number; e: string | number | null; f: string | number }>(
    "SELECT count(*) AS n, coalesce(sum(events_count), 0) AS e, count(*) FILTER (WHERE max_severity IN ('high', 'medium')) AS f FROM investigations WHERE user_id = $1 AND status = 'completed'",
    [userId],
  );
  return { agentsObserved: Number(a.n), investigations: Number(i.n), eventsReconstructed: Number(i.e ?? 0), flaggedExecutions: Number(i.f) };
}

export interface AgentStats {
  executions: number;
  failures: number;
  anomalies: number;
  lastInvestigatedAt: string | null;
}

/** Per-agent totals over stored investigations: executions investigated, failed tool calls, findings. */
export async function agentStats(userId: string): Promise<Map<string, AgentStats>> {
  const rows = await (await db()).query<{ agent_id: string; n: string | number; failures: string | number | null; anomalies: string | number | null; last: string | Date | null }>(
    `SELECT agent_id, count(*) AS n,
            coalesce(sum((report->'stats'->>'failures')::int), 0) AS failures,
            coalesce(sum(findings_count), 0) AS anomalies,
            max(updated_at) AS last
       FROM investigations WHERE user_id = $1 AND status = 'completed' AND agent_id IS NOT NULL GROUP BY agent_id`,
    [userId],
  );
  return new Map(rows.map((r) => [r.agent_id, { executions: Number(r.n), failures: Number(r.failures ?? 0), anomalies: Number(r.anomalies ?? 0), lastInvestigatedAt: iso(r.last) }]));
}
