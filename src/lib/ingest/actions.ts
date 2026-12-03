"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DatabaseNotConfigured } from "@/lib/db";
import { throttle } from "@/lib/security/throttle";
import { currentWorkspace, ensureWorkspace, WorkspaceLimit } from "@/lib/workspace/identity";
import { logActivity, shortName } from "@/lib/workspace/service";
import { createKey, ingestEnabled, KeyLimitReached, revokeKey, rotateKey, workspaceInvited } from "./keys";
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

export async function createKeyAction(_: KeyState, form: FormData): Promise<KeyState> {
  const ws = await currentWorkspace();
  if (!ws || !workspaceInvited(ws.id)) return { error: "SDK ingestion is not enabled for this workspace." };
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
  if (!ws || !workspaceInvited(ws.id)) return { error: "SDK ingestion is not enabled for this workspace." };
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
