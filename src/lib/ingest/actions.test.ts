import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Server actions can be called directly (their forms being hidden is not a protection), so every SDK
 * action must do nothing when SOLACE_INGEST_ENABLED is unset, as in production.
 */
let jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": "203.0.113.70" }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { ensureWorkspace } = await import("@/lib/workspace/identity");
const { createKey } = await import("./keys");
const actions = await import("./actions");

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const count = async (table: string) => Number((await (await db()).query<{ n: string | number }>(`SELECT count(*) AS n FROM ${table}`))[0].n);

beforeEach(async () => {
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  vi.stubEnv("SOLACE_INGEST_ENABLED", "");
  vi.stubEnv("SOLACE_INGEST_WORKSPACES", "*"); // even with an allowlist, the flag decides
  await resetDbForTests();
  resetThrottleForTests();
  jar = new Map();
});
afterEach(() => vi.unstubAllEnvs());

describe("SDK server actions with ingestion disabled (production)", () => {
  it("starting a workspace does nothing", async () => {
    await expect(actions.startWorkspaceAction()).rejects.toMatchObject({ to: "/app/sdk" });
    expect(await count("workspaces")).toBe(0);
    expect(jar.size).toBe(0);
  });

  it("creating or rotating a key is refused and stores nothing", async () => {
    const ws = await ensureWorkspace();
    const existing = await createKey(ws.id, "made while enabled");
    expect(await actions.createKeyAction({}, form({ label: "x" }))).toEqual({ error: "SDK ingestion is not enabled for this workspace." });
    expect(await actions.rotateKeyAction({}, form({ keyId: existing.key.id }))).toEqual({ error: "SDK ingestion is not enabled for this workspace." });
    expect(await count("ingest_keys")).toBe(1);
    const [k] = await (await db()).query<{ revoked_at: unknown }>("SELECT revoked_at FROM ingest_keys");
    expect(k.revoked_at).toBeNull();
  });

  it("revoking a key and investigating a run do nothing", async () => {
    const ws = await ensureWorkspace();
    const { key } = await createKey(ws.id, "k");
    await expect(actions.revokeKeyAction(form({ keyId: key.id }))).rejects.toMatchObject({ to: "/app/sdk" });
    const [k] = await (await db()).query<{ revoked_at: unknown }>("SELECT revoked_at FROM ingest_keys");
    expect(k.revoked_at).toBeNull();
    await expect(actions.investigateRunAction(form({ runId: "run-1" }))).rejects.toMatchObject({ to: "/app/sdk" });
    expect(await count("investigations")).toBe(0);
  });

  it("with the flag on, the same calls work (the gate is the only difference)", async () => {
    vi.stubEnv("SOLACE_INGEST_ENABLED", "1");
    await ensureWorkspace();
    expect((await actions.createKeyAction({}, form({ label: "laptop" }))).secret).toMatch(/^solace_ik_/);
  });
});
