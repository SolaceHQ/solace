import "server-only";
import { randomBytes } from "node:crypto";
import { db, type Db } from "@/lib/db";
import { newId, randomToken, sha256 } from "@/lib/security/crypto";

/**
 * Browsers attached to a workspace, and the two ways to attach another one. No accounts, no email,
 * no personal data: whoever holds a valid transfer link or recovery code gets the workspace, and the
 * interface says exactly that.
 *
 *  - Transfer link (primary): created by an attached browser, single use, valid for 15 minutes. The
 *    token travels in the URL fragment, so it is never sent to a server in a request line, logged,
 *    or leaked in a Referer header; the recover page submits it in a form.
 *  - Recovery code (opt-in backup): 140 random bits, shown once, single use. Creating a new one
 *    invalidates the previous one.
 *  - Only SHA-256 hashes are stored. Consumption is one conditional UPDATE, so a link or code can attach
 *    at most one browser even under concurrent use. It runs in one transaction with the new session's
 *    INSERT: if the session cannot be created, the link or code stays unused and can be tried again.
 *  - Revoking a browser makes its cookie useless at once. If it was the workspace's first browser, the
 *    legacy `workspaces.token_hash` is replaced by the hash of a discarded random value, so even code
 *    from before sessions (a rollback) can no longer recognise it.
 *  - Recovery and transfer never extend a workspace's life; visits by its browsers do.
 */
export const LINK_MINUTES = 15;
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U
export const CODE_LENGTH = 28; // 140 bits

export type TransferKind = "link" | "code";

export interface AttachedBrowser {
  id: string;
  label: string;
  via: "original" | "created" | "transfer" | "recovery";
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

const iso = (d: string | Date) => new Date(d).toISOString();

export async function listBrowsers(workspaceId: string, currentSessionId: string): Promise<AttachedBrowser[]> {
  const rows = await (await db()).query<{ id: string; label: string | null; via: AttachedBrowser["via"]; created_at: string | Date; last_seen_at: string | Date }>(
    "SELECT id, label, via, created_at, last_seen_at FROM workspace_sessions WHERE workspace_id = $1 AND revoked_at IS NULL ORDER BY created_at",
    [workspaceId],
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label ?? (r.via === "original" ? "The browser that created this workspace" : "A browser"),
    via: r.via,
    createdAt: iso(r.created_at),
    lastSeenAt: iso(r.last_seen_at),
    current: r.id === currentSessionId,
  }));
}

/** Replace the legacy token hash if it names a session that is no longer valid. */
async function retireLegacyHash(d: Db, workspaceId: string, sessionIds: string[]) {
  if (!sessionIds.length) return;
  await d.query(
    "UPDATE workspaces SET token_hash = $3 WHERE id = $1 AND token_hash IN (SELECT token_hash FROM workspace_sessions WHERE workspace_id = $1 AND id = ANY($2::text[]))",
    [workspaceId, sessionIds, sha256(`retired:${randomToken()}`)],
  );
}

/** Revoke another browser of this workspace. The current browser cannot revoke itself here (it can delete the workspace or detach). */
export async function revokeBrowser(workspaceId: string, currentSessionId: string, sessionId: string): Promise<boolean> {
  if (sessionId === currentSessionId) return false;
  const d = await db();
  const rows = await d.query<{ id: string }>("UPDATE workspace_sessions SET revoked_at = now() WHERE workspace_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id", [workspaceId, sessionId]);
  await retireLegacyHash(d, workspaceId, rows.map((r) => r.id));
  return rows.length > 0;
}

/** Revoke every browser of this workspace except the current one. Returns how many were revoked. */
export async function revokeOtherBrowsers(workspaceId: string, currentSessionId: string): Promise<number> {
  const d = await db();
  const rows = await d.query<{ id: string }>("UPDATE workspace_sessions SET revoked_at = now() WHERE workspace_id = $1 AND id <> $2 AND revoked_at IS NULL RETURNING id", [workspaceId, currentSessionId]);
  await retireLegacyHash(d, workspaceId, rows.map((r) => r.id));
  return rows.length;
}

/** Detach this browser from the workspace (the workspace stays for its other browsers). */
export async function detachBrowser(workspaceId: string, sessionId: string): Promise<void> {
  const d = await db();
  await d.query("UPDATE workspace_sessions SET revoked_at = now() WHERE workspace_id = $1 AND id = $2", [workspaceId, sessionId]);
  await retireLegacyHash(d, workspaceId, [sessionId]);
}

export async function countBrowsers(workspaceId: string): Promise<number> {
  const [{ n }] = await (await db()).query<{ n: string | number }>("SELECT count(*) AS n FROM workspace_sessions WHERE workspace_id = $1 AND revoked_at IS NULL", [workspaceId]);
  return Number(n);
}

/** A new transfer link token (single use, LINK_MINUTES). Earlier unused links of this workspace stop working. */
export async function createTransferLink(workspaceId: string, sessionId: string): Promise<{ token: string; expiresAt: string }> {
  const d = await db();
  await d.query("DELETE FROM workspace_transfers WHERE workspace_id = $1 AND kind = 'link' AND used_at IS NULL", [workspaceId]);
  const token = randomToken(32);
  const [r] = await d.query<{ expires_at: string | Date }>(
    `INSERT INTO workspace_transfers (id, workspace_id, kind, token_hash, created_by, expires_at) VALUES ($1, $2, 'link', $3, $4, now() + interval '${LINK_MINUTES} minutes') RETURNING expires_at`,
    [newId("wtr"), workspaceId, sha256(token), sessionId],
  );
  return { token, expiresAt: iso(r.expires_at) };
}

/** Format a recovery code for display: groups of four. */
export const formatCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1-");
/** Canonical form of a typed code: upper case, separators removed, easily confused letters mapped. */
export const normalizeCode = (input: string) => input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");

/** A new recovery code (shown once). The previous code stops working. */
export async function createRecoveryCode(workspaceId: string, sessionId: string): Promise<string> {
  const d = await db();
  await d.query("DELETE FROM workspace_transfers WHERE workspace_id = $1 AND kind = 'code' AND used_at IS NULL", [workspaceId]);
  const bytes = randomBytes(CODE_LENGTH);
  const code = Array.from(bytes, (b) => CODE_ALPHABET[b % 32]).join(""); // 256 % 32 == 0: unbiased
  await d.query("INSERT INTO workspace_transfers (id, workspace_id, kind, token_hash, created_by) VALUES ($1, $2, 'code', $3, $4)", [newId("wtr"), workspaceId, sha256(`code:${code}`), sessionId]);
  return formatCode(code);
}

export async function recoveryCodeCreatedAt(workspaceId: string): Promise<string | null> {
  const [r] = await (await db()).query<{ created_at: string | Date }>("SELECT created_at FROM workspace_transfers WHERE workspace_id = $1 AND kind = 'code' AND used_at IS NULL", [workspaceId]);
  return r ? iso(r.created_at) : null;
}

const hashFor = (kind: TransferKind, secret: string) => (kind === "code" ? sha256(`code:${normalizeCode(secret)}`) : sha256(secret));

export const LINK_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const wellFormed = (kind: TransferKind, secret: string) => (kind === "link" ? LINK_PATTERN.test(secret) : normalizeCode(secret).length === CODE_LENGTH && [...normalizeCode(secret)].every((c) => CODE_ALPHABET.includes(c)));

/** Which live workspace a link or code would attach to, without using it. */
export async function peekTransfer(kind: TransferKind, secret: string): Promise<string | null> {
  if (!wellFormed(kind, secret)) return null;
  const [r] = await (await db()).query<{ workspace_id: string }>(
    `SELECT t.workspace_id FROM workspace_transfers t JOIN workspaces w ON w.id = t.workspace_id
      WHERE t.token_hash = $1 AND t.kind = $2 AND t.used_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND w.expires_at > now()`,
    [hashFor(kind, secret), kind],
  );
  return r?.workspace_id ?? null;
}

/** Test hook: make redemption fail after the link or code is marked used, to prove the whole redemption rolls back. */
let failAfterConsume = false;
export function failRedemptionAfterConsumeForTests(on: boolean) {
  failAfterConsume = on;
}

/**
 * Use a link or code: it is marked used and a new session (with a new token) is created for this
 * browser, in one transaction. Either both happen or neither does, so a failure while creating the
 * session never burns a single-use code (a recovery code may be the only way back into a workspace).
 * Concurrent redemptions of the same link or code: the conditional UPDATE matches for one of them only
 * (the others wait for its row lock, then see `used_at` set), so at most one session is ever created.
 * Returns the workspace id and the new cookie token, or null if the link or code is unknown, used,
 * expired, or its workspace is gone.
 */
export async function consumeTransfer(kind: TransferKind, secret: string, label: string): Promise<{ workspaceId: string; token: string; sessionId: string } | null> {
  if (!wellFormed(kind, secret)) return null;
  const sessionId = newId("wss");
  const token = randomToken();
  return (await db()).transaction(async (tx) => {
    const [r] = await tx.query<{ workspace_id: string }>(
      `UPDATE workspace_transfers t SET used_at = now(), used_by = $3
         FROM workspaces w
        WHERE t.token_hash = $1 AND t.kind = $2 AND t.used_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
          AND w.id = t.workspace_id AND w.expires_at > now()
        RETURNING t.workspace_id`,
      [hashFor(kind, secret), kind, sessionId],
    );
    if (!r) return null;
    if (failAfterConsume) throw new Error("injected redemption fault after consume");
    await tx.query("INSERT INTO workspace_sessions (id, workspace_id, token_hash, via, label) VALUES ($1, $2, $3, $4, $5)", [sessionId, r.workspace_id, sha256(token), kind === "link" ? "transfer" : "recovery", label]);
    return { workspaceId: r.workspace_id, token, sessionId };
  });
}
