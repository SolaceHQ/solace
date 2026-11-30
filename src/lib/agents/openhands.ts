import "server-only";
import { z } from "zod";

/**
 * OpenHands Cloud REST API client (documented at docs.openhands.dev, Cloud API reference).
 *  - verify:        GET /api/v1/users/me
 *  - conversations: GET /api/v1/app-conversations/search (limit <= 100, page_id paging)
 *  - events:        GET /api/v1/conversation/{id}/events/search (limit <= 100, page_id paging)
 * Auth: the API reference names the header X-Access-Token; the guide's examples use
 * "Authorization: Bearer". Verification tries both and records the one that works.
 * Responses are validated; anything unexpected is reported, never guessed at.
 */
export const OPENHANDS_CLOUD_URL = "https://app.all-hands.dev";
export type AuthHeader = "x-access-token" | "bearer";

export interface Connection {
  baseUrl: string;
  apiKey: string;
  authHeader: AuthHeader | null;
}

export type OhError = { kind: "invalid-key" | "unreachable" | "timeout" | "rate-limited" | "unexpected"; detail: string };
export class OpenHandsError extends Error {
  constructor(readonly info: OhError) {
    super(info.detail);
  }
}

/** Base URLs: https only, except localhost (tests and local development). */
/**
 * The servers Solace will call with a user's key. Only OpenHands Cloud: accepting any URL would let a
 * user make Solace's server send requests to arbitrary (including internal) addresses. Self-hosted
 * servers are a planned integration. SOLACE_ALLOW_LOCAL_AGENT_URL=1 additionally allows
 * http://localhost and http://127.0.0.1 for local development and the end-to-end tests; it is ignored
 * on Vercel.
 */
const ALLOWED_HOSTS = new Set([new URL(OPENHANDS_CLOUD_URL).hostname]);
export const localAgentUrlAllowed = () => process.env.SOLACE_ALLOW_LOCAL_AGENT_URL === "1" && process.env.VERCEL !== "1";

export function validBaseUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return null;
    if (u.protocol === "https:" && ALLOWED_HOSTS.has(u.hostname) && !u.port) return u.origin;
    if (localAgentUrlAllowed() && u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) return u.origin;
    return null;
  } catch {
    return null;
  }
}

const headersFor = (apiKey: string, h: AuthHeader): Record<string, string> =>
  h === "bearer" ? { authorization: `Bearer ${apiKey}`, accept: "application/json" } : { "x-access-token": apiKey, accept: "application/json" };

async function call(c: { baseUrl: string; apiKey: string }, h: AuthHeader, path: string): Promise<Response> {
  try {
    return await fetch(`${c.baseUrl}${path}`, { headers: headersFor(c.apiKey, h), signal: AbortSignal.timeout(15_000), cache: "no-store", redirect: "manual" });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new OpenHandsError(timeout ? { kind: "timeout", detail: "OpenHands did not respond within 15 seconds." } : { kind: "unreachable", detail: `Could not reach ${new URL(c.baseUrl).host}.` });
  }
}

function failure(res: Response): OpenHandsError {
  if (res.status === 401 || res.status === 403) return new OpenHandsError({ kind: "invalid-key", detail: `OpenHands rejected the API key (HTTP ${res.status}).` });
  if (res.status === 429) return new OpenHandsError({ kind: "rate-limited", detail: "OpenHands is rate limiting requests. Try again shortly." });
  return new OpenHandsError({ kind: "unexpected", detail: `OpenHands responded with HTTP ${res.status}.` });
}

const me = z.object({ email: z.string().nullish(), org_name: z.string().nullish(), id: z.string().nullish() }).passthrough();

/** Verify a key against GET /api/v1/users/me. Returns the working header and an account label. */
export async function verifyConnection(c: { baseUrl: string; apiKey: string }): Promise<{ authHeader: AuthHeader; account: string | null }> {
  let last: OpenHandsError | null = null;
  for (const h of ["x-access-token", "bearer"] as const) {
    const res = await call(c, h, "/api/v1/users/me");
    if (res.ok) {
      const body = me.safeParse(await res.json().catch(() => null));
      if (!body.success) throw new OpenHandsError({ kind: "unexpected", detail: "OpenHands answered, but not with the documented user profile. Check the server URL." });
      return { authHeader: h, account: body.data.email ?? body.data.org_name ?? null };
    }
    last = failure(res);
    if (last.info.kind !== "invalid-key") break; // only an auth rejection is worth retrying with the other header
  }
  throw last!;
}

const conversation = z
  .object({
    id: z.string(),
    title: z.string().nullish(),
    created_at: z.string().nullish(),
    updated_at: z.string().nullish(),
    execution_status: z.string().nullish(),
    sandbox_status: z.string().nullish(),
    llm_model: z.string().nullish(),
    selected_repository: z.string().nullish(),
  })
  .passthrough();
const conversationPage = z.object({ items: z.array(conversation), next_page_id: z.string().nullish() });
export type Conversation = z.infer<typeof conversation>;

function authed(c: Connection): AuthHeader {
  return c.authHeader ?? "x-access-token";
}

export async function listConversations(c: Connection, limit = 20): Promise<Conversation[]> {
  const res = await call(c, authed(c), `/api/v1/app-conversations/search?limit=${Math.min(100, Math.max(1, limit))}`);
  if (!res.ok) throw failure(res);
  const page = conversationPage.safeParse(await res.json().catch(() => null));
  if (!page.success) throw new OpenHandsError({ kind: "unexpected", detail: "OpenHands returned conversations in an unexpected format." });
  return page.data.items;
}

export async function getConversation(c: Connection, id: string): Promise<Conversation | null> {
  const res = await call(c, authed(c), `/api/v1/app-conversations?ids=${encodeURIComponent(id)}`);
  if (!res.ok) throw failure(res);
  const body = (await res.json().catch(() => null)) as unknown;
  const list = z.array(conversation.nullable()).safeParse(Array.isArray(body) ? body : (body as { items?: unknown })?.items);
  return list.success ? (list.data.find((x) => x?.id === id) ?? null) : null;
}

/** Raw events of one conversation, oldest first, at most `max` (pages of 100). */
export async function fetchEvents(c: Connection, conversationId: string, max = 500): Promise<{ events: unknown[]; truncated: boolean }> {
  const events: unknown[] = [];
  let pageId: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ limit: "100", sort_order: "TIMESTAMP" });
    if (pageId) qs.set("page_id", pageId);
    const res = await call(c, authed(c), `/api/v1/conversation/${encodeURIComponent(conversationId)}/events/search?${qs}`);
    if (!res.ok) throw failure(res);
    const body = (await res.json().catch(() => null)) as { items?: unknown; next_page_id?: unknown } | null;
    if (!body || !Array.isArray(body.items)) throw new OpenHandsError({ kind: "unexpected", detail: "OpenHands returned events in an unexpected format." });
    events.push(...body.items);
    pageId = typeof body.next_page_id === "string" && body.next_page_id ? body.next_page_id : null;
    if (!pageId) return { events, truncated: false };
    if (events.length >= max) return { events: events.slice(0, max), truncated: true };
  }
}
