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
const { saveCase, getCase, listCases, MAX_CASES_PER_WORKSPACE } = await import("./cases");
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

describe("actions", () => {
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
