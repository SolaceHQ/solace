"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DatabaseNotConfigured } from "@/lib/db";
import { throttle } from "@/lib/security/throttle";
import { TURNSTILE_FIELD, verifyTurnstile } from "@/lib/security/turnstile";
import { OPENHANDS_CLOUD_URL, validBaseUrl } from "@/lib/agents/openhands";
import { clientKey, currentWorkspace, deleteCurrentWorkspace, ensureWorkspace, WorkspaceLimit } from "./identity";
import { addAgent, AgentLimitReached, getAgent, investigateConversation, removeAgent, verifyAgent, type Troubleshooting } from "./service";

/**
 * Workspace actions. No accounts: each action acts on the visitor's anonymous workspace (cookie),
 * and every query is scoped to it, so one visitor can never read or change another's agents,
 * keys or investigations. Writes are throttled per workspace and per client.
 */
export interface ConnectState {
  error?: string;
  fields?: Record<string, string>;
  values?: { name?: string; baseUrl?: string };
}

export interface VerifyState {
  status?: "connected" | "failed";
  problem?: Troubleshooting | null;
  account?: string | null;
  error?: string;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

const WINDOW = 15 * 60_000;
const NO_DB = "Workspaces are not available on this deployment yet: no database is configured.";

/** Per-client limit when clients can be told apart (otherwise per-workspace limits still apply). */
async function clientLimited(action: string, max: number): Promise<boolean> {
  const key = await clientKey();
  return key !== "shared" && !throttle(`${action}:client:${key}`, max, WINDOW).ok;
}

const connectSchema = z.object({
  name: z.string().trim().min(1, "Give this connection a name.").max(80, "Use at most 80 characters."),
  apiKey: z.string().trim().min(8, "Paste the API key from OpenHands Cloud.").max(500, "That does not look like an OpenHands API key."),
  baseUrl: z.string().trim().max(200),
});

/** Store an OpenHands Cloud connection in this browser's workspace, verify it, then show the result. */
export async function connectAgentAction(_: ConnectState, form: FormData): Promise<ConnectState> {
  const values = { name: str(form, "name"), baseUrl: str(form, "baseUrl") || OPENHANDS_CLOUD_URL };
  const parsed = connectSchema.safeParse({ name: values.name, apiKey: str(form, "apiKey"), baseUrl: values.baseUrl });
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const i of parsed.error.issues) fields[String(i.path[0])] ??= i.message;
    return { fields, values };
  }
  const base = validBaseUrl(parsed.data.baseUrl);
  if (!base) return { fields: { baseUrl: "Use the https:// address of OpenHands Cloud." }, values };
  if (await clientLimited("connect", 30)) return { error: "Too many connection attempts from this network. Wait a few minutes and try again.", values };
  const bot = await verifyTurnstile(str(form, TURNSTILE_FIELD) || null);
  if (!bot.ok) return { error: bot.reason, values };

  let agentId: string;
  try {
    const ws = await ensureWorkspace();
    if (!throttle(`connect:${ws.id}`, 20, WINDOW).ok) return { error: "Too many connection attempts. Wait a few minutes and try again.", values };
    const agent = await addAgent(ws.id, { name: parsed.data.name, baseUrl: base, apiKey: parsed.data.apiKey });
    agentId = (await verifyAgent(ws.id, agent.id)).agent.id;
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return { error: NO_DB, values };
    if (e instanceof WorkspaceLimit || e instanceof AgentLimitReached) return { error: e.message, values };
    throw e;
  }
  revalidatePath("/app", "layout");
  redirect(`/app/agents/${agentId}`);
}

/** Re-run verification for a stored connection. */
export async function verifyAgentAction(_: VerifyState, form: FormData): Promise<VerifyState> {
  const ws = await currentWorkspace();
  const agentId = str(form, "agentId");
  if (!ws || !(await getAgent(ws.id, agentId))) return { error: "This connection no longer exists." };
  await ensureWorkspace(); // extends the workspace's expiry (it is in use)
  if (!throttle(`verify:${ws.id}`, 30, WINDOW).ok || (await clientLimited("verify", 60))) return { error: "Too many verification attempts. Wait a few minutes and try again." };
  const { agent, problem } = await verifyAgent(ws.id, agentId);
  revalidatePath("/app", "layout");
  return { status: agent.status === "connected" ? "connected" : "failed", problem, account: agent.account };
}

/** Investigate one conversation and open the result. */
export async function investigateAction(form: FormData): Promise<void> {
  const ws = await currentWorkspace();
  const agentId = str(form, "agentId");
  if (!ws) redirect("/app/connect");
  await ensureWorkspace(); // extends the workspace's expiry (it is in use)
  if (!throttle(`investigate:${ws.id}`, 30, WINDOW).ok || (await clientLimited("investigate", 60))) redirect(`/app/agents/${agentId}?error=rate-limited`);
  let id: string;
  try {
    id = await investigateConversation(ws.id, agentId, str(form, "conversationId"));
  } catch {
    // Unknown, foreign or disconnected agent, or an invalid conversation id: nothing is revealed.
    redirect("/app/agents");
  }
  revalidatePath("/app", "layout");
  redirect(`/app/investigations/${id}`);
}

export async function removeAgentAction(form: FormData): Promise<void> {
  const ws = await currentWorkspace();
  if (ws) await removeAgent(ws.id, str(form, "agentId"));
  revalidatePath("/app", "layout");
  redirect("/app/agents?removed=1");
}

/** Delete this browser's workspace: agent connections (and their encrypted keys), investigations, activity. */
export async function deleteWorkspaceAction(): Promise<void> {
  await deleteCurrentWorkspace();
  revalidatePath("/app", "layout");
  redirect("/app?deleted=1");
}
