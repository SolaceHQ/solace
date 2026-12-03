import "server-only";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { db, DatabaseNotConfigured, type Db } from "@/lib/db";
import { maybeRunHousekeeping } from "@/lib/ingest/retention";
import { newId, randomToken, sha256 } from "@/lib/security/crypto";
import { throttle } from "@/lib/security/throttle";
import { clientKeyFrom } from "@/lib/server/rateLimit";

/**
 * Anonymous workspaces. There are no accounts: a browser holds a workspace through a random 256-bit
 * token in an HttpOnly, SameSite=Lax cookie (Secure over HTTPS). Only the token's SHA-256 is stored, so
 * a database leak does not yield usable workspace cookies.
 *
 *  - Reading never creates anything: pages show an empty workspace until the visitor acts.
 *  - The first write (connecting an agent) creates the workspace and sets the cookie.
 *  - Each browser attached to a workspace is a session (workspace_sessions). The first browser's
 *    session has the same token hash as `workspaces.token_hash`, so cookies issued before sessions
 *    existed keep working. More browsers are attached with a transfer link or a recovery code
 *    (lib/workspace/sessions.ts); a revoked session's cookie stops working at once.
 *  - Inactive workspaces expire after WORKSPACE_DAYS; each write, and each visit by any of its
 *    browsers (at most once a day), extends the expiry. SDK ingestion never does. Expired workspaces
 *    and everything in them (encrypted agent keys, investigations) are deleted.
 *  - Anyone holding a valid cookie, transfer link or recovery code has the workspace.
 */
export const WORKSPACE_COOKIE = "solace_workspace";
export const WORKSPACE_DAYS = 30;

export interface Workspace {
  id: string;
  createdAt: string;
  expiresAt: string;
  /** This browser's session. */
  sessionId: string;
}

async function secureRequest(): Promise<boolean> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h.get("host") ?? "");
}

/** Client identity for abuse limits (see lib/server/rateLimit). "shared" when the deployment cannot tell clients apart. */
export async function clientKey(): Promise<string> {
  return clientKeyFrom(new Request("http://solace.internal/", { headers: await headers() }));
}

type Row = { id: string; created_at: string | Date; expires_at: string | Date; last_seen_at: string | Date; session_id: string; session_seen: string | Date };
const toWorkspace = (r: Row): Workspace => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(), sessionId: r.session_id });

/**
 * The live workspace and session a cookie token belongs to, or undefined. A workspace created by older
 * code during a rolling deploy may not have a session yet: it is found by its own token hash, and only
 * if it has no sessions at all (so a revoked browser can never come back this way), and gets its first
 * session now.
 */
export async function resolveToken(d: Db, token: string | undefined): Promise<Row | undefined> {
  if (!token || token.length > 200) return undefined;
  const hash = sha256(token);
  const q = `SELECT w.id, w.created_at, w.expires_at, w.last_seen_at, s.id AS session_id, s.last_seen_at AS session_seen
               FROM workspace_sessions s JOIN workspaces w ON w.id = s.workspace_id
              WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND w.expires_at > now()`;
  const [r] = await d.query<Row>(q, [hash]);
  if (r) return r;
  const [legacy] = await d.query<{ id: string }>(
    "SELECT w.id FROM workspaces w WHERE w.token_hash = $1 AND w.expires_at > now() AND NOT EXISTS (SELECT 1 FROM workspace_sessions s WHERE s.workspace_id = w.id)",
    [hash],
  );
  if (!legacy) return undefined;
  await d.query("INSERT INTO workspace_sessions (id, workspace_id, token_hash, via, created_at, last_seen_at) SELECT 'wss_' || id, id, token_hash, 'original', created_at, last_seen_at FROM workspaces WHERE id = $1 ON CONFLICT DO NOTHING", [legacy.id]);
  return (await d.query<Row>(q, [hash]))[0];
}

/** Extend a workspace's life from a visit or write by one of its browsers. */
async function touch(d: Db, r: Row, exp: Date) {
  await d.query("UPDATE workspaces SET last_seen_at = now(), expires_at = GREATEST(expires_at, $2) WHERE id = $1", [r.id, exp.toISOString()]);
  await d.query("UPDATE workspace_sessions SET last_seen_at = now() WHERE id = $1", [r.session_id]);
}

/** The visitor's workspace, or null if they have none yet (or no database is configured). Memoised per request. */
export const currentWorkspace = cache(async (): Promise<Workspace | null> => {
  const token = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  if (!token || token.length > 200) return null;
  try {
    const d = await db();
    const r = await resolveToken(d, token);
    if (!r) return null;
    // A visit by one of the workspace's browsers keeps it alive (the proxy slides the cookie). At most
    // one write a day per browser. SDK ingestion never does this, so an orphaned workspace still expires.
    if (Date.now() - new Date(r.session_seen).getTime() > 86_400_000) {
      const exp = expiry();
      await touch(d, r, exp);
      return { ...toWorkspace(r), expiresAt: new Date(Math.max(exp.getTime(), new Date(r.expires_at).getTime())).toISOString() };
    }
    return toWorkspace(r);
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return null;
    throw e;
  }
});

export class WorkspaceLimit extends Error {}

export const expiry = () => new Date(Date.now() + WORKSPACE_DAYS * 86_400_000);

export async function setWorkspaceCookie(token: string, expires: Date) {
  (await cookies()).set(WORKSPACE_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: await secureRequest(), path: "/", expires });
}

/**
 * For server actions that write: the visitor's workspace, created on first use. Extends its expiry.
 * Creation is limited per client (and globally when clients cannot be told apart) to bound abuse.
 */
export async function ensureWorkspace(): Promise<Workspace> {
  const d = await db();
  const token = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const existing = await resolveToken(d, token);
  if (existing && token) {
    const exp = expiry();
    await touch(d, existing, exp);
    await setWorkspaceCookie(token, exp);
    return { ...toWorkspace(existing), expiresAt: exp.toISOString() };
  }
  const client = await clientKey();
  const limit = client === "shared" ? throttle("workspace-create:global", 500, 3_600_000) : throttle(`workspace-create:${client}`, 20, 3_600_000);
  if (!limit.ok) throw new WorkspaceLimit("Too many new workspaces from this network. Try again later.");
  // Opportunistic clean-up of expired workspaces (cascades to their data), as before, plus the gated
  // retention housekeeping (lib/ingest/retention).
  await d.query("DELETE FROM workspaces WHERE id IN (SELECT id FROM workspaces WHERE expires_at < now() LIMIT 500)");
  await maybeRunHousekeeping();
  const fresh = randomToken();
  const exp = expiry();
  const id = newId("ws");
  const [r] = await d.query<{ id: string; created_at: string | Date; expires_at: string | Date }>(
    "INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id, created_at, expires_at",
    [id, sha256(fresh), exp.toISOString()],
  );
  const sessionId = newId("wss");
  await d.query("INSERT INTO workspace_sessions (id, workspace_id, token_hash, via, label) VALUES ($1, $2, $3, 'created', $4)", [sessionId, id, sha256(fresh), await browserLabel()]);
  await setWorkspaceCookie(fresh, exp);
  return { id: r.id, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(), sessionId };
}

/** A coarse, non-identifying label for a browser ("Chrome on macOS"), shown in the list of attached browsers. */
export async function browserLabel(): Promise<string> {
  const ua = (await headers()).get("user-agent") ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return os ? `${browser} on ${os}` : browser;
}

/** Delete the visitor's workspace and everything in it (for every attached browser), and forget the cookie. */
export async function deleteCurrentWorkspace() {
  const jar = await cookies();
  const d = await db();
  const r = await resolveToken(d, jar.get(WORKSPACE_COOKIE)?.value);
  if (r) await d.query("DELETE FROM workspaces WHERE id = $1", [r.id]);
  jar.delete(WORKSPACE_COOKIE);
}
