/**
 * Publicly shared OpenHands conversations CONSTRUCTED FROM THE DOCUMENTED SCHEMA (OpenHands Cloud OpenAPI,
 * tag "Sharing": SharedConversation and EventPage), not recorded from a live conversation. Used by unit
 * tests and the e2e mock server.
 */
import { SAMPLE_EVENTS } from "./fixtures";

const t = (s: number) => new Date(Date.UTC(2026, 10, 29, 12, 0, s)).toISOString();

/** A shared conversation: the sample scenario plus a command whose output leaks a token. */
export const SHARED_ID = "5f1c2b3a4d5e6f708192a3b4c5d6e7f8";
/** More events than Solace reads (650; Solace stops at 500). */
export const SHARED_LONG_ID = "0a0b0c0d0e0f10111213141516171819";
/** Not shared: OpenHands answers [null]. */
export const SHARED_PRIVATE_ID = "ffffffffffffffffffffffffffffffff";
/** OpenHands fails (HTTP 503). */
export const SHARED_DOWN_ID = "dddddddddddddddddddddddddddddddd";

/** A fake secret planted in the shared events; it must never be analysed, stored or displayed. */
export const PLANTED_SECRET = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

export const sharedConversation = (id: string, title = "Shared: fix failing config writer") => ({
  id,
  created_by_user_id: "owner-user-id-not-kept",
  sandbox_id: "sandbox-not-kept",
  selected_repository: "example/repo",
  selected_branch: "main",
  git_provider: "github",
  title,
  pr_number: [],
  llm_model: "example-model",
  metrics: null,
  parent_conversation_id: null,
  sub_conversation_ids: [],
  created_at: t(0),
  updated_at: t(60),
});

const text = (s: string) => [{ type: "text", text: s }];

export const SHARED_EVENTS: unknown[] = [
  ...SAMPLE_EVENTS,
  {
    kind: "ActionEvent",
    id: "s1",
    timestamp: t(50),
    source: "agent",
    thought: [],
    tool_name: "terminal",
    tool_call_id: "call-s1",
    tool_call: { id: "call-s1", name: "terminal", arguments: JSON.stringify({ command: "git push" }), origin: "completion" },
    llm_response_id: "resp-s1",
    action: { kind: "TerminalAction", command: "git push" },
  },
  {
    kind: "ObservationEvent",
    id: "s2",
    timestamp: t(52),
    source: "environment",
    tool_name: "terminal",
    tool_call_id: "call-s1",
    action_id: "s1",
    observation: { kind: "TerminalObservation", command: "git push", content: text(`remote: Invalid credentials for https://x:${PLANTED_SECRET}@github.com/example/repo\nfatal: Authentication failed`), is_error: false, exit_code: 128, timeout: false },
  },
];

/** 650 events: 325 successful terminal calls, each an action and its observation. */
export const LONG_EVENTS: unknown[] = Array.from({ length: 325 }, (_, i) => [
  {
    kind: "ActionEvent",
    id: `l${i}a`,
    timestamp: new Date(Date.UTC(2026, 10, 30, 10, 0, 0) + i * 2000).toISOString(),
    source: "agent",
    thought: [],
    tool_name: "terminal",
    tool_call_id: `lc${i}`,
    tool_call: { id: `lc${i}`, name: "terminal", arguments: JSON.stringify({ command: `echo ${i}` }), origin: "completion" },
    llm_response_id: `r${i}`,
    action: { kind: "TerminalAction", command: `echo ${i}` },
  },
  {
    kind: "ObservationEvent",
    id: `l${i}o`,
    timestamp: new Date(Date.UTC(2026, 10, 30, 10, 0, 1) + i * 2000).toISOString(),
    source: "environment",
    tool_name: "terminal",
    tool_call_id: `lc${i}`,
    action_id: `l${i}a`,
    observation: { kind: "TerminalObservation", command: `echo ${i}`, content: text(String(i)), is_error: false, exit_code: 0, timeout: false },
  },
]).flat();

/** Serve the sharing endpoints for the fixtures above (pages of `limit`, page_id = offset). */
export function serveShared(url: URL): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (p === "/api/shared-conversations") {
    const ids = url.searchParams.getAll("ids");
    if (ids.includes(SHARED_DOWN_ID)) return { status: 503, body: { detail: "Service unavailable" } };
    return { status: 200, body: ids.map((id) => (id === SHARED_ID ? sharedConversation(id) : id === SHARED_LONG_ID ? sharedConversation(id, "Long shared run") : null)) };
  }
  const id = url.searchParams.get("conversation_id");
  const events = id === SHARED_ID ? SHARED_EVENTS : id === SHARED_LONG_ID ? LONG_EVENTS : [];
  if (p === "/api/shared-events/count") return { status: 200, body: events.length };
  if (p === "/api/shared-events/search") {
    const limit = Math.min(100, Number(url.searchParams.get("limit")) || 100);
    // The sample conversation is served in pages of 8 to exercise paging.
    const size = id === SHARED_ID ? Math.min(limit, 8) : limit;
    const offset = Number(url.searchParams.get("page_id") ?? 0) || 0;
    const items = events.slice(offset, offset + size);
    const next = offset + size < events.length ? String(offset + size) : null;
    return { status: 200, body: { items, next_page_id: next } };
  }
  return null;
}
