import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/lib/db";
import { randomToken, sha256 } from "./crypto";
import { findUserById, type User } from "./users";

export const SESSION_COOKIE = "solace_session";
const SESSION_DAYS = 30;

/**
 * Sessions: a random token in an HttpOnly, SameSite=Lax cookie; only its SHA-256 is stored, so a
 * database leak does not yield usable sessions. Secure whenever the request arrived over HTTPS.
 */
async function secureRequest(): Promise<boolean> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  const host = h.get("host") ?? "";
  return !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

export async function startSession(userId: string) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await (await db()).query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [sha256(token), userId, expires.toISOString()]);
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: await secureRequest(), path: "/", expires });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await (await db()).query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
  jar.delete(SESSION_COOKIE);
}

export async function endAllSessions(userId: string) {
  await (await db()).query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

/** The signed-in user for this request, or null. Expired sessions are removed. Memoised per request. */
export const currentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || token.length > 200) return null;
  const d = await db();
  const [s] = await d.query<{ user_id: string; expires_at: string | Date }>("SELECT user_id, expires_at FROM sessions WHERE token_hash = $1", [sha256(token)]);
  if (!s) return null;
  if (new Date(s.expires_at).getTime() < Date.now()) {
    await d.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
    return null;
  }
  return findUserById(s.user_id);
});

/** For protected pages and actions: the user, or a redirect to log in (returning here afterwards). */
export async function requireUser(next?: string): Promise<User> {
  const u = await currentUser();
  if (!u) redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  return u;
}

/** Only same-site relative paths are followed after login (no open redirects). */
export function safeNext(next: string | null | undefined, fallback = "/app"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
