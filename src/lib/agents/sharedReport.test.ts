import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSharedConversationUrl, SharedConversationError, SHARED_LIMITS, type SharedLink } from "./openhandsShared";
import { buildSharedReport, redactDeep } from "./sharedReport";
import { PLANTED_SECRET, serveShared, SHARED_DOWN_ID, SHARED_ID, SHARED_LONG_ID, SHARED_PRIVATE_ID } from "./sharedFixtures";
import { reconstructConversation } from "./reconstruct";
import { SAMPLE_EVENTS } from "./fixtures";

const CLOUD = "https://app.all-hands.dev";
const link = (id: string): SharedLink => ({ origin: CLOUD, conversationId: id, url: `${CLOUD}/canvas/shared/conversations/${id}` });

/** fetch stand-in serving the documented sharing endpoints from fixtures; records every request. */
let calls: { url: string; init?: RequestInit }[] = [];
function stubFetch(override?: (u: URL) => Response | Promise<Response> | null) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const u = new URL(String(input));
    const o = override?.(u);
    if (o) return o;
    const out = serveShared(u);
    return out ? new Response(JSON.stringify(out.body), { status: out.status, headers: { "content-type": "application/json" } }) : new Response("{}", { status: 404 });
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("share link validation", () => {
  beforeEach(() => vi.stubEnv("SOLACE_ALLOW_LOCAL_AGENT_URL", ""));
  it("accepts OpenHands Cloud share links and rebuilds a canonical link", () => {
    for (const raw of [
      `${CLOUD}/canvas/shared/conversations/${SHARED_ID}`,
      `  ${CLOUD}/canvas/shared/conversations/${SHARED_ID}/  `,
      `${CLOUD}/canvas/shared/conversations/${SHARED_ID}?utm_source=x#top`,
      `${CLOUD}/shared/conversations/${SHARED_ID}`,
    ]) {
      const r = parseSharedConversationUrl(raw);
      expect(r).toEqual({ ok: true, link: link(SHARED_ID) });
    }
  });
  it("rejects anything else, with a reason", () => {
    const bad: [string, RegExp][] = [
      ["", /share link/],
      ["not a url", /share link/],
      [`http://app.all-hands.dev/canvas/shared/conversations/${SHARED_ID}`, /OpenHands Cloud/],
      [`https://app.all-hands.dev:8443/canvas/shared/conversations/${SHARED_ID}`, /OpenHands Cloud/],
      [`https://evil.example/canvas/shared/conversations/${SHARED_ID}`, /OpenHands Cloud/],
      [`https://app.all-hands.dev.evil.example/canvas/shared/conversations/${SHARED_ID}`, /OpenHands Cloud/],
      [`https://user:pw@app.all-hands.dev/canvas/shared/conversations/${SHARED_ID}`, /share link/],
      [`http://127.0.0.1:8545/canvas/shared/conversations/${SHARED_ID}`, /OpenHands Cloud/],
      [`${CLOUD}/canvas/conversations/${SHARED_ID}`, /private conversation/],
      [`${CLOUD}/conversations/${SHARED_ID}`, /private conversation/],
      [`${CLOUD}/canvas/shared/conversations/abc`, /valid OpenHands conversation id/],
      [`${CLOUD}/canvas/shared/conversations/..%2F..%2Fapi%2Fv1%2Fusers%2Fme`, /valid OpenHands conversation id/],
      [`${CLOUD}/canvas/shared/conversations/${SHARED_ID}/extra`, /share link/],
      [`${CLOUD}/api/shared-conversations?ids=${SHARED_ID}`, /share link/],
      [`${CLOUD}/canvas/shared/conversations/${"a".repeat(600)}`, /too long/],
    ];
    for (const [raw, msg] of bad) {
      const r = parseSharedConversationUrl(raw);
      expect(r.ok, raw).toBe(false);
      if (!r.ok) expect(r.error, raw).toMatch(msg);
    }
  });
  it("allows http://127.0.0.1 only for local tests, never on Vercel", () => {
    vi.stubEnv("SOLACE_ALLOW_LOCAL_AGENT_URL", "1");
    expect(parseSharedConversationUrl(`http://127.0.0.1:8545/canvas/shared/conversations/${SHARED_ID}`).ok).toBe(true);
    vi.stubEnv("VERCEL", "1");
    expect(parseSharedConversationUrl(`http://127.0.0.1:8545/canvas/shared/conversations/${SHARED_ID}`).ok).toBe(false);
  });
});

describe("redactDeep", () => {
  it("redacts every string in nested values and counts changes, leaving structure intact", () => {
    const v = { a: [`token=${PLANTED_SECRET}`, 3, null, { b: `Bearer ${PLANTED_SECRET}` }], kind: "ActionEvent", n: true };
    const r = redactDeep(v);
    expect(JSON.stringify(r.value)).not.toContain(PLANTED_SECRET);
    expect(r.changed).toBe(2);
    expect((r.value as { kind: string }).kind).toBe("ActionEvent");
    expect((r.value as { a: unknown[] }).a[1]).toBe(3);
  });
});

describe("buildSharedReport", () => {
  const fixed = () => new Date("2026-12-04T12:00:00.000Z");

  it("reads a shared conversation through the documented endpoints, unauthenticated, and reconstructs it", async () => {
    stubFetch();
    const { report, name } = await buildSharedReport(link(SHARED_ID), fixed);
    // Only the public sharing endpoints, only on OpenHands Cloud, with no credentials, no redirects followed.
    for (const c of calls) {
      expect(c.url.startsWith(`${CLOUD}/api/shared-`)).toBe(true);
      expect(JSON.stringify(c.init?.headers ?? {})).not.toMatch(/token|authorization/i);
      expect(c.init?.redirect).toBe("manual");
    }
    expect(calls.filter((c) => c.url.includes("/api/shared-events/search")).length).toBe(2); // 16 events in pages of 8
    expect(name).toBe("Shared: fix failing config writer");
    expect(report.framework).toBe("openhands");
    expect(report.conversation).toMatchObject({ id: SHARED_ID, executionStatus: null, model: "example-model", repository: "example/repo" });
    expect(report.stats.events).toBe(16);
    expect(report.stats.toolCalls).toBe(6);
    expect(report.stats.retries).toBeGreaterThan(0);
    expect(report.findings.length).toBeGreaterThan(0);
    // Timestamps and results are kept where the source has them.
    const push = report.timeline.find((s) => s.type === "tool" && s.id === "call-s1");
    expect(push).toMatchObject({ type: "tool", status: "failed", startedAt: "2026-11-29T12:00:50.000Z", finishedAt: "2026-11-29T12:00:52.000Z" });
    expect(report.source).toEqual({ kind: "openhands-shared", url: `${CLOUD}/canvas/shared/conversations/${SHARED_ID}`, retrievedAt: "2026-12-04T12:00:00.000Z", eventsRead: 16, eventsTotal: 16, incomplete: false, redactedValues: 1 });
    expect(report.fetchedAt).toBe("2026-12-04T12:00:00.000Z");
    expect(report.limitations.join(" ")).toMatch(/publicly shared OpenHands Cloud conversation, read on 2026-12-04T12:00:00.000Z/);
    expect(report.limitations.join(" ")).toMatch(/does not publish the execution status/);
    expect(report.limitations.join(" ")).not.toMatch(/Incomplete/);
  });

  it("never lets the planted secret or the owner's ids into the report", async () => {
    stubFetch();
    const { report } = await buildSharedReport(link(SHARED_ID), fixed);
    const json = JSON.stringify(report);
    expect(json).not.toContain(PLANTED_SECRET);
    expect(json).toContain("[REDACTED]");
    expect(json).not.toContain("owner-user-id-not-kept");
    expect(json).not.toContain("sandbox-not-kept");
  });

  it("finds the same timeline and findings as a connected investigation of the same events", async () => {
    stubFetch((u) => {
      if (u.pathname === "/api/shared-events/search") return new Response(JSON.stringify({ items: SAMPLE_EVENTS, next_page_id: null }), { status: 200 });
      return null;
    });
    const { report } = await buildSharedReport(link(SHARED_ID), fixed);
    const direct = reconstructConversation({ ...report.conversation }, SAMPLE_EVENTS, { truncated: false, fetchedAt: report.fetchedAt });
    expect(report.findings).toEqual(direct.findings);
    expect(report.timeline).toEqual(direct.timeline);
    expect(report.limitations.slice(0, direct.limitations.length)).toEqual(direct.limitations);
  });

  it("stops at the event cap, says so, and reports the total OpenHands gives", async () => {
    stubFetch();
    const { report } = await buildSharedReport(link(SHARED_LONG_ID), fixed);
    expect(report.stats.events).toBe(SHARED_LIMITS.maxEvents);
    expect(report.source).toMatchObject({ eventsRead: 500, eventsTotal: 650, incomplete: true });
    expect(report.limitations.join(" ")).toMatch(/Incomplete: Solace reads at most 500 events per shared conversation; 500 of 650 were read/);
    expect(calls.filter((c) => c.url.includes("/api/shared-events/search")).length).toBe(5);
    expect(calls.some((c) => c.url.includes("/api/shared-events/count"))).toBe(true);
    // No status and only part of the run: it is never reported as finished.
    expect(report.outcome?.status).toBe("unknown");
    expect(report.summary).not.toMatch(/finished/);
  });

  it("reports a recorded error as a failed outcome, but never infers that a run completed", async () => {
    stubFetch();
    const failed = (await buildSharedReport(link(SHARED_ID), fixed)).report;
    expect(failed.outcome?.status).toBe("failed"); // ConversationErrorEvent in the events
    stubFetch((u) => (u.pathname === "/api/shared-events/search" ? new Response(JSON.stringify({ items: [], next_page_id: null }), { status: 200 }) : null));
    expect((await buildSharedReport(link(SHARED_ID), fixed)).report.outcome?.status).toBe("unknown");
  });

  it("keeps what was read when the deadline passes mid-way, and marks the report incomplete", async () => {
    let pages = 0;
    stubFetch((u) => {
      if (u.pathname === "/api/shared-events/search" && ++pages > 2) throw Object.assign(new Error("slow"), { name: "TimeoutError" });
      return null;
    });
    const { report } = await buildSharedReport(link(SHARED_LONG_ID), fixed);
    expect(report.source).toMatchObject({ eventsRead: 200, incomplete: true });
    expect(report.limitations.join(" ")).toMatch(/too slow to return every event, so only the first 200 of 650 events were read/);
  });

  it("explains each failure without storing or guessing", async () => {
    const cases: [string, (u: URL) => Response | null, SharedConversationError["kind"], RegExp][] = [
      [SHARED_PRIVATE_ID, () => null, "not-shared", /not publicly shared/],
      [SHARED_DOWN_ID, () => null, "unexpected", /HTTP 503/],
      [SHARED_ID, () => new Response("{}", { status: 429 }), "rate-limited", /limiting requests/],
      [SHARED_ID, () => new Response("{}", { status: 404 }), "not-shared", /did not find/],
      [SHARED_ID, () => new Response("", { status: 302, headers: { location: "https://evil.example/" } }), "unexpected", /HTTP 302/],
      [SHARED_ID, () => new Response("<html>", { status: 200 }), "unexpected", /not with JSON/],
      [SHARED_ID, () => new Response(JSON.stringify({ items: "nope" }), { status: 200 }), "unexpected", /unexpected format/],
      [SHARED_ID, () => new Response("x".repeat(SHARED_LIMITS.maxResponseBytes + 1), { status: 200 }), "unexpected", /more data/],
    ];
    for (const [id, o, kind, msg] of cases) {
      stubFetch(o);
      const e = await buildSharedReport(link(id)).catch((x: unknown) => x);
      expect(e, id).toBeInstanceOf(SharedConversationError);
      expect((e as SharedConversationError).kind, id).toBe(kind);
      expect((e as Error).message, id).toMatch(msg);
    }
    // Network failure and timeout.
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(buildSharedReport(link(SHARED_ID))).rejects.toMatchObject({ kind: "unreachable" });
    vi.stubGlobal("fetch", async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    });
    await expect(buildSharedReport(link(SHARED_ID))).rejects.toMatchObject({ kind: "timeout" });
  });
});
