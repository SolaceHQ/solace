"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DatabaseNotConfigured } from "@/lib/db";
import { throttle } from "@/lib/security/throttle";
import { TURNSTILE_FIELD, verifyTurnstile } from "@/lib/security/turnstile";
import { clientKey, currentWorkspace, ensureWorkspace, WorkspaceLimit } from "@/lib/workspace/identity";
import { logActivity, shortName } from "@/lib/workspace/service";
import { admitWorkspace, AdmissionRefused, ingestEnabled, selfServeOpen, workspaceAdmitted } from "./admission";
import { createKey, KeyLimitReached, revokeKey, rotateKey } from "./keys";
import { buildRunInvestigation } from "./runs";

/**
 * SDK actions, all from the workspace's own browser (cookie). Keys are shown once, in the action's
 * response, and never stored in a readable form. Every action is scoped to the caller's workspace,
 * and every action does nothing unless SDK ingestion is enabled on this deployment (server actions can
 * be called directly, so hiding their forms is not enough).
 */
export interface KeyState {
  error?: string;
  /** The new key, shown once. */
  secret?: string;
  label?: string;
}

const WINDOW = 15 * 60_000;
const labelSchema = z.string().trim().min(1, "Give the key a name, e.g. where it is used.").max(60, "Use at most 60 characters.");
const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

/** Start a workspace for this browser (so it has an id to be invited with). */
export async function startWorkspaceAction(): Promise<void> {
  if (!ingestEnabled()) redirect("/app/sdk");
  try {
    await ensureWorkspace();
  } catch (e) {
    if (e instanceof WorkspaceLimit || e instanceof DatabaseNotConfigured) redirect("/app/sdk?error=workspace");
    throw e;
  }
  revalidatePath("/app", "layout");
  redirect("/app/sdk");
}

export interface JoinState {
  error?: string;
}

const REFUSALS: Record<string, string> = {
  closed: "Self-serve sign-up for SDK ingestion is not open right now.",
  blocked: "SDK ingestion is not available for this workspace.",
  "daily-limit": "Today's sign-ups for SDK ingestion are full. Try again tomorrow (UTC).",
  capacity: "SDK ingestion has reached its current capacity. Try again later.",
};

/**
 * Self-serve sign-up: start a workspace for this browser if it has none, and enable SDK ingestion for
 * it. Requires accepting the terms and the privacy policy; the accepted terms version is recorded with
 * the admission. Bounded per client (here) and per day and in total (admitWorkspace).
 */
export async function joinSdkAction(_: JoinState, form: FormData): Promise<JoinState> {
  if (!selfServeOpen()) return { error: REFUSALS.closed };
  if (form.get("accept") !== "on") return { error: "Accept the terms and the privacy policy to continue." };
  const client = await clientKey();
  // Per client per hour; when the deployment cannot tell clients apart, all share one larger bucket.
  if (!throttle(`ingest-join:${client}`, client === "shared" ? 50 : 5, 60 * 60_000).ok) return { error: "Too many sign-ups from this network. Try again later." };
  const bot = await verifyTurnstile(str(form, TURNSTILE_FIELD) || null);
  if (!bot.ok) return { error: bot.reason };
  let ws;
  try {
    ws = await ensureWorkspace();
  } catch (e) {
    if (e instanceof WorkspaceLimit || e instanceof DatabaseNotConfigured) return { error: "A workspace could not be created right now. Try again later." };
    throw e;
  }
  try {
    const r = await admitWorkspace(ws.id);
    if (!r.already) await logActivity(ws.id, "ingest-admitted", "Enabled SDK ingestion (accepted the terms and privacy policy)");
  } catch (e) {
    if (e instanceof AdmissionRefused) return { error: REFUSALS[e.reason] };
    throw e;
  }
  revalidatePath("/app", "layout");
  redirect("/app/sdk?joined=1");
}

export async function createKeyAction(_: KeyState, form: FormData): Promise<KeyState> {
  const ws = await currentWorkspace();
  if (!ws || !(await workspaceAdmitted(ws.id))) return { error: "SDK ingestion is not enabled for this workspace." };
  const label = labelSchema.safeParse(str(form, "label"));
  if (!label.success) return { error: label.error.issues[0].message };
  if (!throttle(`ingest-key:${ws.id}`, 20, WINDOW).ok) return { error: "Too many key changes. Wait a few minutes and try again." };
  await ensureWorkspace(); // extends the workspace's expiry (it is in use)
  try {
    const { secret, key } = await createKey(ws.id, label.data);
    await logActivity(ws.id, "ingest-key-created", `Created ingestion key "${shortName(key.label)}" (${key.prefix}…)`);
    revalidatePath("/app/sdk");
    return { secret, label: key.label };
  } catch (e) {
    if (e instanceof KeyLimitReached) return { error: e.message };
    throw e;
  }
}

export async function rotateKeyAction(_: KeyState, form: FormData): Promise<KeyState> {
  const ws = await currentWorkspace();
  if (!ws || !(await workspaceAdmitted(ws.id))) return { error: "SDK ingestion is not enabled for this workspace." };
  if (!throttle(`ingest-key:${ws.id}`, 20, WINDOW).ok) return { error: "Too many key changes. Wait a few minutes and try again." };
  const rotated = await rotateKey(ws.id, str(form, "keyId"));
  if (!rotated) return { error: "This key no longer exists or is already revoked." };
  await logActivity(ws.id, "ingest-key-revoked", `Rotated ingestion key "${shortName(rotated.key.label)}": ${rotated.revoked.prefix}… revoked, ${rotated.key.prefix}… created`);
  revalidatePath("/app/sdk");
  return { secret: rotated.secret, label: rotated.key.label };
}

export async function revokeKeyAction(form: FormData): Promise<void> {
  if (!ingestEnabled()) redirect("/app/sdk");
  const ws = await currentWorkspace();
  if (ws) {
    const k = await revokeKey(ws.id, str(form, "keyId"));
    if (k) await logActivity(ws.id, "ingest-key-revoked", `Revoked ingestion key "${shortName(k.label)}" (${k.prefix}…)`);
  }
  revalidatePath("/app/sdk");
  redirect("/app/sdk?revoked=1");
}

/** Build (or rebuild) the investigation of a run now, also for runs without an end. */
export async function investigateRunAction(form: FormData): Promise<void> {
  if (!ingestEnabled()) redirect("/app/sdk");
  const ws = await currentWorkspace();
  if (!ws) redirect("/app/sdk");
  if (!throttle(`investigate:${ws.id}`, 30, WINDOW).ok) redirect("/app/sdk?error=rate-limited");
  const id = await buildRunInvestigation(ws.id, str(form, "runId").slice(0, 128));
  if (!id) redirect("/app/sdk");
  revalidatePath("/app", "layout");
  redirect(`/app/investigations/${id}`);
}
