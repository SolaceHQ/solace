import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANTED_SECRET, serveShared, SHARED_DOWN_ID, SHARED_ID, SHARED_PRIVATE_ID } from "@/lib/agents/sharedFixtures";

/**
 * "Investigate a shared OpenHands conversation": the server action end to end, against the documented
 * sharing endpoints (served from fixtures), with the in-memory database.
 */
let jar = new Map<string, string>();
let ip = "203.0.113.80";
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": ip }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { currentWorkspace } = await import("./identity");
const { investigateSharedAction } = await import("./actions");
const { getInvestigation, listInvestigations, listSignals, sourceLabel } = await import("./service");

const CLOUD = "https://app.all-hands.dev";
const shareUrl = (id: string) => `${CLOUD}/canvas/shared/conversations/${id}`;
const form = (url: string) => {
  const f = new FormData();
  f.set("url", url);
  return f;
};
const count = async (table: string) => Number((await (await db()).query<{ n: string | number }>(`SELECT count(*) AS n FROM ${table}`))[0].n);
let requests = 0;

beforeEach(async () => {
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  vi.stubEnv("SOLACE_ALLOW_LOCAL_AGENT_URL", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  await resetDbForTests();
  resetThrottleForTests();
  jar = new Map();
  ip = "203.0.113.80";
  requests = 0;
  vi.stubGlobal("fetch", async (input: string) => {
    requests++;
    const u = new URL(String(input));
    if (u.origin !== CLOUD) throw new Error(`unexpected request to ${u.origin}`);
    const out = serveShared(u);
    return new Response(JSON.stringify(out?.body ?? {}), { status: out?.status ?? 404 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Run the action; a redirect is returned as { to }. */
async function submit(url: string): Promise<{ to?: string; error?: string; field?: string }> {
  try {
    return await investigateSharedAction({}, form(url));
  } catch (e) {
    if (e && typeof e === "object" && "to" in e) return { to: (e as { to: string }).to };
    throw e;
  }
}

describe("investigateSharedAction", () => {
  it("investigates a shared conversation from its link, stores a redacted report labelled with its source", async () => {
    const r = await submit(shareUrl(SHARED_ID));
    expect(r.to).toMatch(/^\/app\/investigations\/inv_/);
    const ws = await currentWorkspace();
    expect(ws).not.toBeNull();
    const id = r.to!.split("/").pop()!;
    const inv = await getInvestigation(ws!.id, id);
    expect(inv).toMatchObject({ source: "openhands-shared", agentId: null, sourceRef: SHARED_ID, status: "completed", executionStatus: null, name: "Shared: fix failing config writer" });
    expect(inv!.report!.source).toMatchObject({ kind: "openhands-shared", url: shareUrl(SHARED_ID), eventsRead: 16, incomplete: false });
    expect(sourceLabel(inv!.agentName, inv!.source)).toBe("Shared OpenHands conversation");
    // Nothing unredacted is stored anywhere.
    const dump = JSON.stringify(await (await db()).query("SELECT * FROM investigations")) + JSON.stringify(await (await db()).query("SELECT * FROM activity"));
    expect(dump).not.toContain(PLANTED_SECRET);
    expect(dump).not.toContain("owner-user-id-not-kept");
    // Listed, and its findings are signals, with the right source.
    expect((await listInvestigations(ws!.id))[0]).toMatchObject({ id, source: "openhands-shared" });
    const signals = await listSignals(ws!.id);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.source === "openhands-shared")).toBe(true);
  });

  it("rejects invalid links before any request, and stores nothing", async () => {
    for (const url of ["", "https://evil.example/x", `${CLOUD}/conversations/${SHARED_ID}`, "javascript:alert(1)"]) {
      const r = await submit(url);
      expect(r.field, url).toBeTruthy();
    }
    expect(requests).toBe(0);
    expect(await count("workspaces")).toBe(0);
  });

  it("reports OpenHands failures without creating a workspace or an investigation", async () => {
    expect((await submit(shareUrl(SHARED_PRIVATE_ID))).error).toMatch(/not publicly shared/);
    expect((await submit(shareUrl(SHARED_DOWN_ID))).error).toMatch(/HTTP 503/);
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom: internal detail");
    });
    const r = await submit(shareUrl(SHARED_ID));
    expect(r.error).toMatch(/could not be reached/);
    expect(r.error).not.toMatch(/internal detail/);
    expect(await count("workspaces")).toBe(0);
    expect(await count("investigations")).toBe(0);
  });

  it("limits requests per client", async () => {
    // 1 attempt before the workspace exists (per-client bucket), then 15 per workspace in 15 minutes.
    for (let i = 0; i < 16; i++) expect((await submit(shareUrl(SHARED_ID))).to, `attempt ${i + 1}`).toBeTruthy();
    expect((await submit(shareUrl(SHARED_ID))).error).toMatch(/Too many shared conversations/);
    const before = requests;
    expect((await submit(shareUrl(SHARED_ID))).error).toMatch(/Too many/);
    expect(requests).toBe(before); // refused before contacting OpenHands
  });

  it("enforces the per-workspace and global daily limits from stored rows", async () => {
    vi.stubEnv("SOLACE_SHARED_IMPORTS_PER_WORKSPACE_DAY", "2");
    expect((await submit(shareUrl(SHARED_ID))).to).toBeTruthy();
    expect((await submit(shareUrl(SHARED_ID))).to).toBeTruthy();
    expect((await submit(shareUrl(SHARED_ID))).error).toMatch(/at most 2 shared conversations a day/);

    vi.stubEnv("SOLACE_SHARED_IMPORTS_PER_WORKSPACE_DAY", "");
    vi.stubEnv("SOLACE_SHARED_IMPORTS_PER_DAY", "2");
    jar = new Map(); // another visitor, another network
    ip = "203.0.113.81";
    expect((await submit(shareUrl(SHARED_ID))).error).toMatch(/today's limit/);
    expect(await count("investigations")).toBe(2);
  });
});
