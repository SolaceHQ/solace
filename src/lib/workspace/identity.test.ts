import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** An in-memory cookie jar and request headers standing in for next/headers. */
const jar = new Map<string, string>();
let requestHeaders = new Headers({ host: "localhost:3000" });
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => requestHeaders,
}));
// React's per-request cache would memoise across calls in a test; use the plain function.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { resetHousekeepingForTests } = await import("@/lib/ingest/retention");
const { currentWorkspace, deleteCurrentWorkspace, ensureWorkspace, WORKSPACE_COOKIE, WorkspaceLimit } = await import("./identity");
const { addAgent, getAgent, listAgents, MAX_AGENTS_PER_WORKSPACE, AgentLimitReached } = await import("./service");

beforeEach(async () => {
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  await resetDbForTests();
  resetThrottleForTests();
  resetHousekeepingForTests();
  jar.clear();
  requestHeaders = new Headers({ host: "localhost:3000", "x-real-ip": "203.0.113.7" });
});
afterEach(() => vi.unstubAllEnvs());

describe("anonymous workspaces", () => {
  it("reading creates nothing; the first write creates a workspace and a random cookie whose hash only is stored", async () => {
    expect(await currentWorkspace()).toBeNull();
    expect(jar.size).toBe(0);
    const ws = await ensureWorkspace();
    const token = jar.get(WORKSPACE_COOKIE)!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await (await db()).query<{ token_hash: string }>("SELECT token_hash FROM workspaces");
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await currentWorkspace())?.id).toBe(ws.id);
    // The same browser keeps its workspace.
    expect((await ensureWorkspace()).id).toBe(ws.id);
  });

  it("a visit by the workspace's browser extends its expiry at most once a day; nothing else does", async () => {
    const ws = await ensureWorkspace();
    const d = await db();
    await d.query("UPDATE workspaces SET expires_at = now() + interval '3 days' WHERE id = $1", [ws.id]);
    await d.query("UPDATE workspace_sessions SET last_seen_at = now() - interval '2 hours' WHERE workspace_id = $1", [ws.id]);
    const recent = await currentWorkspace();
    expect(new Date(recent!.expiresAt).getTime() - Date.now()).toBeLessThan(4 * 86_400_000);
    await d.query("UPDATE workspace_sessions SET last_seen_at = now() - interval '2 days' WHERE workspace_id = $1", [ws.id]);
    const visited = await currentWorkspace();
    expect(new Date(visited!.expiresAt).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
  });

  it("isolates workspaces: another browser cannot see or reach this workspace's agents", async () => {
    const a = await ensureWorkspace();
    const agent = await addAgent(a.id, { name: "Mine", baseUrl: "https://oh.test", apiKey: "secret-key-a" });
    jar.clear(); // a different browser
    const b = await ensureWorkspace();
    expect(b.id).not.toBe(a.id);
    expect(await listAgents(b.id)).toEqual([]);
    expect(await getAgent(b.id, agent.id)).toBeNull();
    // The stored agent never carries the key, encrypted or not.
    expect(JSON.stringify(await listAgents(a.id))).not.toMatch(/secret-key-a|secret_enc|v1\./);
  });

  it("a forged or unknown cookie is just an empty workspace", async () => {
    await ensureWorkspace();
    jar.set(WORKSPACE_COOKIE, "forged-token-value");
    expect(await currentWorkspace()).toBeNull();
    jar.set(WORKSPACE_COOKIE, "x".repeat(500));
    expect(await currentWorkspace()).toBeNull();
  });

  it("expired workspaces are not served and are purged with their data", async () => {
    const ws = await ensureWorkspace();
    await addAgent(ws.id, { name: "Old", baseUrl: "https://oh.test", apiKey: "k-12345678" });
    await (await db()).query("UPDATE workspaces SET expires_at = now() - interval '1 day' WHERE id = $1", [ws.id]);
    expect(await currentWorkspace()).toBeNull();
    jar.clear();
    await ensureWorkspace(); // creation runs the purge
    expect(await (await db()).query("SELECT id FROM workspaces WHERE id = $1", [ws.id])).toEqual([]);
    expect(await (await db()).query("SELECT id FROM agents")).toEqual([]);
  });

  it("deleting the workspace removes its data and forgets the cookie", async () => {
    const ws = await ensureWorkspace();
    await addAgent(ws.id, { name: "A", baseUrl: "https://oh.test", apiKey: "k-12345678" });
    await deleteCurrentWorkspace();
    expect(jar.has(WORKSPACE_COOKIE)).toBe(false);
    expect(await (await db()).query("SELECT id FROM agents")).toEqual([]);
  });

  it("limits new workspaces per client and agents per workspace", async () => {
    for (let i = 0; i < 20; i++) {
      jar.clear();
      await ensureWorkspace();
    }
    jar.clear();
    await expect(ensureWorkspace()).rejects.toBeInstanceOf(WorkspaceLimit);
    requestHeaders = new Headers({ host: "localhost:3000", "x-real-ip": "203.0.113.8" });
    const ws = await ensureWorkspace();
    for (let i = 0; i < MAX_AGENTS_PER_WORKSPACE; i++) await addAgent(ws.id, { name: `A${i}`, baseUrl: "https://oh.test", apiKey: "k-12345678" });
    await expect(addAgent(ws.id, { name: "one too many", baseUrl: "https://oh.test", apiKey: "k-12345678" })).rejects.toBeInstanceOf(AgentLimitReached);
  });
});
