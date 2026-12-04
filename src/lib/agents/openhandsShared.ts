import "server-only";
import { z } from "zod";
import { localAgentUrlAllowed, OPENHANDS_CLOUD_URL } from "./openhands";

/**
 * Publicly shared OpenHands Cloud conversations, read without an API key.
 *
 * Endpoints (OpenHands Cloud OpenAPI, tag "Sharing", no security requirement; github.com/OpenHands/docs
 * openapi/openhands-cloud.json, checked 2026-12-04):
 *  - GET /api/shared-conversations?ids=<id>      -> (SharedConversation | null)[]
 *  - GET /api/shared-events/search?conversation_id=<id>&limit<=100&sort_order=TIMESTAMP&page_id=...
 *                                                -> { items: Event[], next_page_id }
 *  - GET /api/shared-events/count?conversation_id=<id> -> integer
 * Only conversations whose owner turned on "Public Share" are returned; anything else comes back as null.
 * The events use the same schema as the authenticated events/search endpoint, so the existing OpenHands
 * adapter reads them unchanged. Responses are validated; anything unexpected is reported, never guessed at.
 *
 * Safety: requests only ever go to OpenHands Cloud (or, for local tests only, http://localhost or
 * http://127.0.0.1 when SOLACE_ALLOW_LOCAL_AGENT_URL=1 off Vercel). The conversation id is validated
 * and URL-encoded, redirects are not followed, every request has a timeout, every response body is
 * size-capped and the whole retrieval has a deadline.
 */

export type SharedErrorKind = "not-shared" | "unreachable" | "timeout" | "rate-limited" | "unexpected";
export class SharedConversationError extends Error {
  constructor(
    readonly kind: SharedErrorKind,
    detail: string,
  ) {
    super(detail);
  }
}

export interface SharedLink {
  /** The OpenHands server: always https://app.all-hands.dev outside local tests. */
  origin: string;
  conversationId: string;
  /** The canonical share link, rebuilt from the parts (never the raw input). */
  url: string;
}

export type ParsedLink = { ok: true; link: SharedLink } | { ok: false; error: string };

const ID = /^[A-Za-z0-9_-]{8,100}$/;
const MAX_URL = 500;
const SHARED_PATHS = [/^\/canvas\/shared\/conversations\/([^/]+)\/?$/, /^\/shared\/conversations\/([^/]+)\/?$/];
const PRIVATE_PATHS = [/^\/canvas\/conversations\/[^/]+\/?$/, /^\/conversations\/[^/]+\/?$/];

const NOT_A_SHARE_LINK = "Paste the share link of a publicly shared OpenHands Cloud conversation, for example https://app.all-hands.dev/canvas/shared/conversations/<id>.";

/** Validate a submitted share link. Only OpenHands Cloud share links are accepted. */
export function parseSharedConversationUrl(raw: string): ParsedLink {
  const input = raw.trim();
  if (!input) return { ok: false, error: NOT_A_SHARE_LINK };
  if (input.length > MAX_URL) return { ok: false, error: "That link is too long to be an OpenHands share link." };
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, error: NOT_A_SHARE_LINK };
  }
  if (u.username || u.password) return { ok: false, error: NOT_A_SHARE_LINK };
  const cloud = new URL(OPENHANDS_CLOUD_URL);
  const isCloud = u.protocol === "https:" && u.hostname === cloud.hostname && !u.port;
  const isLocal = localAgentUrlAllowed() && u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname);
  if (!isCloud && !isLocal) return { ok: false, error: "Only conversations shared from OpenHands Cloud (app.all-hands.dev) can be investigated this way." };
  if (PRIVATE_PATHS.some((p) => p.test(u.pathname))) {
    return { ok: false, error: "That is a private conversation link. In OpenHands, turn on Public Share for the conversation and paste the share link it gives you." };
  }
  for (const p of SHARED_PATHS) {
    const m = p.exec(u.pathname);
    if (!m) continue;
    let id: string;
    try {
      id = decodeURIComponent(m[1]);
    } catch {
      return { ok: false, error: NOT_A_SHARE_LINK };
    }
    if (!ID.test(id)) return { ok: false, error: "That share link does not contain a valid OpenHands conversation id." };
    return { ok: true, link: { origin: u.origin, conversationId: id, url: `${u.origin}/canvas/shared/conversations/${id}` } };
  }
  return { ok: false, error: NOT_A_SHARE_LINK };
}

// ---- Retrieval ----

/** Per-request timeout, whole-retrieval deadline, response size cap and event cap. */
export const SHARED_LIMITS = { requestTimeoutMs: 10_000, deadlineMs: 40_000, maxResponseBytes: 5_000_000, maxEvents: 500 };

const sharedConversation = z
  .object({
    id: z.string(),
    title: z.string().nullish(),
    selected_repository: z.string().nullish(),
    selected_branch: z.string().nullish(),
    llm_model: z.string().nullish(),
    created_at: z.string().nullish(),
    updated_at: z.string().nullish(),
    parent_conversation_id: z.string().nullish(),
    sub_conversation_ids: z.array(z.string()).nullish(),
  })
  .passthrough();
export type SharedConversation = z.infer<typeof sharedConversation>;

const eventPage = z.object({ items: z.array(z.unknown()), next_page_id: z.string().nullish() });

async function getJson(link: SharedLink, path: string, deadline: number): Promise<unknown> {
  const left = deadline - Date.now();
  if (left <= 0) throw new SharedConversationError("timeout", "OpenHands took too long to return this conversation.");
  let res: Response;
  try {
    res = await fetch(`${link.origin}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(Math.min(SHARED_LIMITS.requestTimeoutMs, left)),
      cache: "no-store",
      redirect: "manual",
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw timeout
      ? new SharedConversationError("timeout", "OpenHands did not respond in time. Try again shortly.")
      : new SharedConversationError("unreachable", "OpenHands Cloud could not be reached. Try again shortly.");
  }
  if (res.status === 429) throw new SharedConversationError("rate-limited", "OpenHands is limiting requests right now. Try again in a few minutes.");
  if (res.status === 404) throw new SharedConversationError("not-shared", "OpenHands did not find a publicly shared conversation at that link.");
  if (!res.ok) throw new SharedConversationError("unexpected", `OpenHands responded with HTTP ${res.status}.`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SHARED_LIMITS.maxResponseBytes) throw new SharedConversationError("unexpected", "OpenHands returned more data than Solace accepts in one response.");
  const text = await res.text().catch(() => "");
  if (text.length > SHARED_LIMITS.maxResponseBytes) throw new SharedConversationError("unexpected", "OpenHands returned more data than Solace accepts in one response.");
  try {
    return JSON.parse(text);
  } catch {
    throw new SharedConversationError("unexpected", "OpenHands answered, but not with JSON.");
  }
}

/** The conversation's shared metadata. Throws "not-shared" when it is not publicly shared. */
export async function fetchSharedConversation(link: SharedLink, deadline: number): Promise<SharedConversation> {
  const body = await getJson(link, `/api/shared-conversations?ids=${encodeURIComponent(link.conversationId)}`, deadline);
  const list = z.array(sharedConversation.nullable()).safeParse(body);
  if (!list.success) throw new SharedConversationError("unexpected", "OpenHands returned the conversation in an unexpected format.");
  const conv = list.data.find((c) => c?.id === link.conversationId);
  if (!conv) throw new SharedConversationError("not-shared", "This conversation is not publicly shared, or the link is wrong. Its owner can turn on Public Share in OpenHands.");
  return conv;
}

/** Shared events, oldest first, at most SHARED_LIMITS.maxEvents (pages of 100). */
export async function fetchSharedEvents(link: SharedLink, deadline: number): Promise<{ events: unknown[]; truncated: boolean; stoppedEarly: boolean }> {
  const events: unknown[] = [];
  let pageId: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ conversation_id: link.conversationId, limit: "100", sort_order: "TIMESTAMP" });
    if (pageId) qs.set("page_id", pageId);
    let body: unknown;
    try {
      body = await getJson(link, `/api/shared-events/search?${qs}`, deadline);
    } catch (e) {
      // Keep what was read when the deadline passes mid-way; the report says it is incomplete.
      if (e instanceof SharedConversationError && e.kind === "timeout" && events.length > 0) return { events, truncated: true, stoppedEarly: true };
      throw e;
    }
    const page = eventPage.safeParse(body);
    if (!page.success) throw new SharedConversationError("unexpected", "OpenHands returned events in an unexpected format.");
    events.push(...page.data.items);
    pageId = page.data.next_page_id || null;
    if (!pageId) return { events, truncated: false, stoppedEarly: false };
    if (events.length >= SHARED_LIMITS.maxEvents) return { events: events.slice(0, SHARED_LIMITS.maxEvents), truncated: true, stoppedEarly: false };
  }
}

/** Total number of shared events, or null if OpenHands does not say (best effort, for disclosure). */
export async function countSharedEvents(link: SharedLink, deadline: number): Promise<number | null> {
  try {
    const n = await getJson(link, `/api/shared-events/count?conversation_id=${encodeURIComponent(link.conversationId)}`, deadline);
    return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}
