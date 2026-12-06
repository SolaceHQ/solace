import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Cases are stored per workspace, isolated, capped, deleted with the workspace; the actions are throttled. */
let jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": "203.0.113.9" }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, resetDbForTests } = await import("@/lib/db");
const { resetThrottleForTests } = await import("@/lib/security/throttle");
const { saveCase, getCase, listCases, MAX_CASES_PER_WORKSPACE, CaseTooLarge, CaseStorageFull, caseLimits } = await import("./cases");
const { investigateFile } = await import("./investigate");
const { importExecutionAction, investigateIdentifierAction } = await import("./actions");

const trace = readFileSync(join(__dirname, "..", "agents", "__imports__", "langgraph.otlp.json"), "utf8");
const q = async (sql: string, p: unknown[] = []) => (await db()).query(sql, p);
const ws = async (id: string) => q("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `h-${id}`]);
const upload = (name: string, text: string) => {
  const f = new FormData();
  f.set("file", new File([text], name, { type: "application/json" }));
  return f;
};

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("SOLACE_CLIENT_IP_HEADER", "x-real-ip");
  await resetDbForTests();
  resetThrottleForTests();
  jar = new Map();
});

describe("case storage", () => {
  it("is scoped to its workspace and deleted with it", async () => {
    await ws("ws_a");
    await ws("ws_b");
    const id = await saveCase("ws_a", investigateFile("t.json", trace));
    expect(await getCase("ws_a", id)).toBeTruthy();
    expect(await getCase("ws_b", id)).toBeNull();
    expect(await listCases("ws_b")).toHaveLength(0);
    await q("DELETE FROM workspaces WHERE id = 'ws_a'");
    expect(await q("SELECT * FROM agent_cases")).toHaveLength(0);
  });

  it(`keeps the latest ${MAX_CASES_PER_WORKSPACE} per workspace`, async () => {
    await ws("ws_c");
    const c = investigateFile("t.json", trace);
    for (let i = 0; i < MAX_CASES_PER_WORKSPACE + 3; i++) await saveCase("ws_c", c);
    expect(await listCases("ws_c", 100)).toHaveLength(MAX_CASES_PER_WORKSPACE);
  });
});

describe("case storage limits", () => {
  const c = () => investigateFile("t.json", trace);
  const size = Buffer.byteLength(JSON.stringify(c()));
  const total = async (where = "") => Number(((await q(`SELECT COALESCE(sum(bytes), 0) AS b FROM agent_cases ${where}`)) as { b: string | number }[])[0].b);

  it("defaults: 1 MB per case, 5 MB per workspace, 50 MB in all; each overridable", () => {
    expect(caseLimits()).toEqual({ maxCaseBytes: 1_000_000, workspaceMaxBytes: 5_000_000, globalMaxBytes: 50_000_000 });
    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", "1234");
    expect(caseLimits().globalMaxBytes).toBe(1234);
  });

  it("normal use: each case's stored size is recorded and counted", async () => {
    await ws("ws_n");
    for (let i = 0; i < 3; i++) await saveCase("ws_n", c());
    expect(await total()).toBe(3 * size);
    expect(size).toBeLessThan(20_000);
  });

  it("a case over the per-case limit is refused before anything is written", async () => {
    await ws("ws_o");
    vi.stubEnv("SOLACE_CASE_MAX_BYTES", String(size - 1));
    await expect(saveCase("ws_o", c())).rejects.toThrow(CaseTooLarge);
    await expect(saveCase("ws_o", c())).rejects.toThrow(/too large to store .*the limit is/);
    expect(await q("SELECT * FROM agent_cases")).toHaveLength(0);
  });

  it("a full workspace makes room by removing its own oldest cases, never another workspace's", async () => {
    await ws("ws_w");
    await ws("ws_x");
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(Math.floor(3.5 * size)));
    const other = await saveCase("ws_x", c());
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await saveCase("ws_w", c()));
    expect((await listCases("ws_w")).map((x) => x.id)).toEqual(ids.slice(2).reverse());
    expect(await total("WHERE workspace_id = 'ws_w'")).toBeLessThanOrEqual(3.5 * size);
    expect(await getCase("ws_x", other)).toBeTruthy();
  });

  it("when the service-wide storage is full, new cases are refused and nothing is removed", async () => {
    await ws("ws_g1");
    await ws("ws_g2");
    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", String(Math.floor(2.5 * size)));
    await saveCase("ws_g1", c());
    await saveCase("ws_g1", c());
    await expect(saveCase("ws_g2", c())).rejects.toThrow(CaseStorageFull);
    await expect(saveCase("ws_g1", c())).rejects.toThrow(/storage for saved investigations is full/);
    expect(await listCases("ws_g1")).toHaveLength(2);
    expect(await total()).toBe(2 * size);
  });

  it("concurrent saves cannot pass the global or the workspace limit together", async () => {
    for (const id of ["ws_c1", "ws_c2", "ws_c3", "ws_c4"]) await ws(id);
    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", String(3 * size + 10));
    const results = await Promise.allSettled(["ws_c1", "ws_c2", "ws_c3", "ws_c4", "ws_c1", "ws_c2", "ws_c3", "ws_c4"].map((w) => saveCase(w, c())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof CaseStorageFull)).toBe(true);
    expect(await total()).toBeLessThanOrEqual(3 * size + 10);

    await resetDbForTests();
    vi.unstubAllEnvs();
    vi.stubEnv("SOLACE_DB", "memory");
    vi.stubEnv("DATABASE_URL", "");
    await ws("ws_one");
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(2 * size + 10));
    await Promise.all(Array.from({ length: 6 }, () => saveCase("ws_one", c())));
    expect(await total("WHERE workspace_id = 'ws_one'")).toBeLessThanOrEqual(2 * size + 10);
    expect(await listCases("ws_one")).toHaveLength(2);
  });
});

describe("actions", () => {
  it("limits reached in an upload return a clear error and store nothing", async () => {
    vi.stubEnv("SOLACE_CASE_MAX_BYTES", "1000");
    expect(await importExecutionAction({}, upload("trace.json", trace))).toMatchObject({ error: expect.stringMatching(/too large to store/) });
    vi.stubEnv("SOLACE_CASE_MAX_BYTES", "");
    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", "1000");
    expect(await importExecutionAction({}, upload("trace.json", trace))).toMatchObject({ error: expect.stringMatching(/storage for saved investigations is full/) });
    expect(await q("SELECT * FROM agent_cases")).toHaveLength(0);
  });

  it("an upload creates the workspace and the case; the raw file is not stored", async () => {
    await expect(importExecutionAction({}, upload("trace.json", trace))).rejects.toMatchObject({ to: expect.stringMatching(/^\/app\/cases\/case_/) });
    const [row] = (await q("SELECT report FROM agent_cases")) as { report: unknown }[];
    expect(JSON.stringify(row.report)).not.toContain("resourceSpans");
    const [a] = (await q("SELECT kind FROM activity WHERE kind = 'case-created'")) as unknown[];
    expect(a).toBeTruthy();
  });

  it("refuses unrecognised files and identifiers without creating anything", async () => {
    expect(await importExecutionAction({}, upload("x.json", "{}"))).toMatchObject({ error: expect.stringMatching(/did not recognise/) });
    const f = new FormData();
    f.set("q", "https://example.com/x");
    expect(await investigateIdentifierAction({}, f)).toMatchObject({ error: expect.stringMatching(/not fetched/) });
    expect(await q("SELECT * FROM workspaces")).toHaveLength(0);
  });

  it("is throttled per client", async () => {
    const out = [];
    for (let i = 0; i < 12; i++) out.push(await importExecutionAction({}, upload("t.json", trace)).catch((e: { to?: string }) => e.to));
    expect(out.filter((o) => typeof o === "string")).toHaveLength(10);
    expect(out.filter((o) => typeof o === "object" && /Too many investigations/.test((o as { error: string }).error))).toHaveLength(2);
  });
});
