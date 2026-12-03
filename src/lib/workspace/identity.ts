import "server-only";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { db, DatabaseNotConfigured } from "@/lib/db";
import { newId, randomToken, sha256 } from "@/lib/security/crypto";
import { throttle } from "@/lib/security/throttle";
import { clientKeyFrom } from "@/lib/server/rateLimit";

/**
 * Anonymous workspaces. There are no accounts: a visitor's browser holds one workspace, identified by
 * a random 256-bit token in an HttpOnly, SameSite=Lax cookie (Secure over HTTPS). Only the token's
 * SHA-256 is stored, so a database leak does not yield usable workspace cookies.
 *
 *  - Reading never creates anything: pages show an empty workspace until the visitor acts.
 *  - The first write (connecting an agent) creates the workspace and sets the cookie.
 *  - Inactive workspaces expire after WORKSPACE_DAYS; each write, and each visit by the workspace's
 *    browser (at most once a day), extends the expiry. SDK ingestion never does. Expired
 *    workspaces and everything in them (encrypted agent keys, investigations) are deleted.
 *  - Anyone holding the cookie has the workspace: there is no recovery and no cross-device access.
 */
export const WORKSPACE_COOKIE = "solace_workspace";
export const WORKSPACE_DAYS = 30;

export interface Workspace {
  id: string;
  createdAt: string;
  expiresAt: string;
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

type Row = { id: string; created_at: string | Date; expires_at: string | Date };
const toWorkspace = (r: Row): Workspace => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString() });

/** The visitor's workspace, or null if they have none yet (or no database is configured). Memoised per request. */
export const currentWorkspace = cache(async (): Promise<Workspace | null> => {
  const token = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  if (!token || token.length > 200) return null;
  try {
    const d = await db();
    const [r] = await d.query<Row & { last_seen_at: string | Date }>("SELECT id, created_at, expires_at, last_seen_at FROM workspaces WHERE token_hash = $1 AND expires_at > now()", [sha256(token)]);
    if (!r) return null;
    // A visit by the workspace's own browser keeps it alive (the proxy slides the cookie). At most one
    // write a day. SDK ingestion never does this, so an orphaned workspace still expires.
    if (Date.now() - new Date(r.last_seen_at).getTime() > 86_400_000) {
      const exp = expiry();
      await d.query("UPDATE workspaces SET last_seen_at = now(), expires_at = $2 WHERE id = $1", [r.id, exp.toISOString()]);
      return { ...toWorkspace(r), expiresAt: exp.toISOString() };
    }
    return toWorkspace(r);
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return null;
    throw e;
  }
});

export class WorkspaceLimit extends Error {}

const expiry = () => new Date(Date.now() + WORKSPACE_DAYS * 86_400_000);

async function setCookie(token: string, expires: Date) {
  (await cookies()).set(WORKSPACE_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: await secureRequest(), path: "/", expires });
}

/**
 * For server actions that write: the visitor's workspace, created on first use. Extends its expiry.
 * Creation is limited per client (and globally when clients cannot be told apart) to bound abuse.
 */
export async function ensureWorkspace(): Promise<Workspace> {
  const d = await db();
  const token = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const existing = token && token.length <= 200 ? (await d.query<Row>("SELECT id, created_at, expires_at FROM workspaces WHERE token_hash = $1 AND expires_at > now()", [sha256(token)]))[0] : undefined;
  if (existing && token) {
    const exp = expiry();
    await d.query("UPDATE workspaces SET last_seen_at = now(), expires_at = $2 WHERE id = $1", [existing.id, exp.toISOString()]);
    await setCookie(token, exp);
    return { ...toWorkspace(existing), expiresAt: exp.toISOString() };
  }
  const client = await clientKey();
  const limit = client === "shared" ? throttle("workspace-create:global", 500, 3_600_000) : throttle(`workspace-create:${client}`, 20, 3_600_000);
  if (!limit.ok) throw new WorkspaceLimit("Too many new workspaces from this network. Try again later.");
  // Opportunistic clean-up of expired workspaces (cascades to their agents, keys and investigations).
  await d.query("DELETE FROM workspaces WHERE expires_at < now()");
  const fresh = randomToken();
  const exp = expiry();
  const [r] = await d.query<Row>("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id, created_at, expires_at", [newId("ws"), sha256(fresh), exp.toISOString()]);
  await setCookie(fresh, exp);
  return toWorkspace(r);
}

/** Delete the visitor's workspace and everything in it, and forget the cookie. */
export async function deleteCurrentWorkspace() {
  const jar = await cookies();
  const token = jar.get(WORKSPACE_COOKIE)?.value;
  if (token) await (await db()).query("DELETE FROM workspaces WHERE token_hash = $1", [sha256(token)]);
  jar.delete(WORKSPACE_COOKIE);
}
