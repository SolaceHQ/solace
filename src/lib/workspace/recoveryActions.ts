"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, DatabaseNotConfigured } from "@/lib/db";
import { throttle } from "@/lib/security/throttle";
import { TURNSTILE_FIELD, verifyTurnstile } from "@/lib/security/turnstile";
import { browserLabel, clientKey, currentWorkspace, setWorkspaceCookie, WORKSPACE_COOKIE } from "./identity";
import { logActivity } from "./service";
import { consumeTransfer, countBrowsers, createRecoveryCode, createTransferLink, detachBrowser, LINK_MINUTES, peekTransfer, revokeBrowser, revokeOtherBrowsers, type TransferKind } from "./sessions";

/**
 * Recovery and transfer actions (see lib/workspace/sessions.ts). Creating links and codes and revoking
 * browsers act only on the caller's own workspace. Attaching is limited per client and overall, checked
 * by Turnstile when it is configured, and always leaves an activity entry in the workspace.
 */
const WINDOW = 15 * 60_000;
const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

export interface TransferState {
  error?: string;
  link?: string;
  expiresAt?: string;
}
export interface CodeState {
  error?: string;
  code?: string;
}
export interface AttachState {
  error?: string;
  /** This browser already holds another workspace: attaching replaces it here. Ask first. */
  confirmReplace?: boolean;
}

async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "www.solace.fast";
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() ?? (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

export async function createTransferLinkAction(): Promise<TransferState> {
  const ws = await currentWorkspace();
  if (!ws) return { error: "This browser has no workspace to transfer." };
  if (!throttle(`transfer-link:${ws.id}`, 10, WINDOW).ok) return { error: "Too many transfer links. Wait a few minutes and try again." };
  const { token, expiresAt } = await createTransferLink(ws.id, ws.sessionId);
  await logActivity(ws.id, "transfer-created", `Created a transfer link (single use, valid ${LINK_MINUTES} minutes)`);
  revalidatePath("/app/activity");
  return { link: `${await origin()}/app/recover#t=${token}`, expiresAt };
}

export async function createRecoveryCodeAction(): Promise<CodeState> {
  const ws = await currentWorkspace();
  if (!ws) return { error: "This browser has no workspace yet." };
  if (!throttle(`recovery-code:${ws.id}`, 10, WINDOW).ok) return { error: "Too many new codes. Wait a few minutes and try again." };
  const code = await createRecoveryCode(ws.id, ws.sessionId);
  await logActivity(ws.id, "transfer-created", "Created a new recovery code; any earlier code no longer works");
  revalidatePath("/app/settings");
  return { code };
}

export async function revokeBrowserAction(form: FormData): Promise<void> {
  const ws = await currentWorkspace();
  if (ws && (await revokeBrowser(ws.id, ws.sessionId, str(form, "sessionId")))) await logActivity(ws.id, "browser-revoked", "Revoked a browser's access to this workspace");
  revalidatePath("/app", "layout");
  redirect("/app/settings?browsers=revoked");
}

export async function revokeOtherBrowsersAction(): Promise<void> {
  const ws = await currentWorkspace();
  if (ws) {
    const n = await revokeOtherBrowsers(ws.id, ws.sessionId);
    if (n) await logActivity(ws.id, "browser-revoked", `Revoked access for ${n} other browser${n === 1 ? "" : "s"}`);
  }
  revalidatePath("/app", "layout");
  redirect("/app/settings?browsers=revoked");
}

/** Remove this browser from the workspace; only offered while another browser is still attached. */
export async function detachBrowserAction(): Promise<void> {
  const ws = await currentWorkspace();
  if (ws && (await countBrowsers(ws.id)) > 1) {
    await detachBrowser(ws.id, ws.sessionId);
    await logActivity(ws.id, "browser-revoked", "A browser detached itself from this workspace");
    (await cookies()).delete(WORKSPACE_COOKIE);
  }
  revalidatePath("/app", "layout");
  redirect("/app?detached=1");
}

const INVALID = "This link or code is not valid: it may be mistyped, already used, expired, or its workspace may have been deleted.";

export async function attachBrowserAction(_: AttachState, form: FormData): Promise<AttachState> {
  const kind: TransferKind = str(form, "kind") === "code" ? "code" : "link";
  const secret = str(form, "secret").trim().slice(0, 200);
  if (!secret) return { error: kind === "code" ? "Enter the recovery code." : "Open the transfer link you were given." };
  const client = await clientKey();
  const perClient = client === "shared" ? throttle("attach:shared", 100, WINDOW) : throttle(`attach:${client}`, 10, WINDOW);
  if (!perClient.ok || !throttle("attach:global", 500, WINDOW).ok) return { error: "Too many attempts. Wait 15 minutes and try again." };
  const bot = await verifyTurnstile(str(form, TURNSTILE_FIELD) || null);
  if (!bot.ok) return { error: bot.reason };
  try {
    const target = await peekTransfer(kind, secret);
    if (!target) return { error: INVALID };
    const current = await currentWorkspace();
    if (current?.id === target) return { error: "This browser is already attached to that workspace." };
    if (current && str(form, "replace") !== "1") return { confirmReplace: true };
    const label = await browserLabel();
    const used = await consumeTransfer(kind, secret, label);
    if (!used) return { error: INVALID };
    if (current) {
      // This browser leaves its previous workspace (which stays for its other browsers, or until it expires).
      await detachBrowser(current.id, current.sessionId);
      await logActivity(current.id, "browser-revoked", "A browser left this workspace to join another one");
    }
    const [w] = await (await db()).query<{ expires_at: string | Date }>("SELECT expires_at FROM workspaces WHERE id = $1", [used.workspaceId]);
    await setWorkspaceCookie(used.token, new Date(w.expires_at));
    await logActivity(used.workspaceId, "browser-attached", `A new browser was attached with a ${kind === "link" ? "transfer link" : "recovery code"} (${label})`);
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return { error: "Workspaces are not available on this deployment yet." };
    throw e;
  }
  revalidatePath("/app", "layout");
  redirect("/app?attached=1");
}
