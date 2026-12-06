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
const { saveCase: save, getCase, listCases, MAX_CASES_PER_WORKSPACE, CaseTooLarge, CaseStorageFull, WorkspaceCasesFull, caseLimits } = await import("./cases");
const { runHousekeeping } = await import("@/lib/ingest/retention");
const { logActivity } = await import("@/lib/workspace/service");
const { FREE_CASE_RETENTION_HOURS } = await import("./caseRetention");
/** Save and return the id. */
const saveCase = async (w: string, c: Parameters<typeof save>[1]) => (await save(w, c)).id;
/** Move a case's expiry (simulates time passing). */
const expireAt = (id: string, sql: string) => q(`UPDATE agent_cases SET expires_at = ${sql} WHERE id = $1`, [id]);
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

  it(`refuses a case beyond ${MAX_CASES_PER_WORKSPACE} per workspace and deletes nothing to make room`, async () => {
    await ws("ws_c");
    const c = investigateFile("t.json", trace);
    for (let i = 0; i < MAX_CASES_PER_WORKSPACE; i++) await saveCase("ws_c", c);
    await expect(saveCase("ws_c", c)).rejects.toThrow(WorkspaceCasesFull);
    await expect(saveCase("ws_c", c)).rejects.toThrow(/as many saved investigations as it can .* earliest one is deleted at .* UTC/);
    expect(await listCases("ws_c", 100)).toHaveLength(MAX_CASES_PER_WORKSPACE);
  });
});

describe("48-hour retention", () => {
  it("a new case expires 48 hours after creation and records its tier", async () => {
    await ws("ws_r");
    const before = Date.now();
    const { id, expiresAt } = await save("ws_r", investigateFile("t.json", trace));
    const ms = new Date(expiresAt!).getTime() - before;
    expect(FREE_CASE_RETENTION_HOURS).toBe(48);
    expect(ms).toBeGreaterThan(48 * 3_600_000 - 60_000);
    expect(ms).toBeLessThan(48 * 3_600_000 + 60_000);
    expect(await getCase("ws_r", id)).toMatchObject({ retention: "free", expiresAt });
    expect((await listCases("ws_r"))[0]).toMatchObject({ id, retention: "free", expiresAt });
  });

  it("an expired case is never returned, even before it is deleted", async () => {
    await ws("ws_e");
    const id = await saveCase("ws_e", investigateFile("t.json", trace));
    await expireAt(id, "now() - interval '1 second'");
    expect(await getCase("ws_e", id)).toBeNull();
    expect(await listCases("ws_e")).toHaveLength(0);
    expect(await q("SELECT id FROM agent_cases")).toHaveLength(1); // still stored, but unreachable
  });

  it("housekeeping deletes expired cases and their activity entries, and nothing else", async () => {
    await ws("ws_h1");
    await ws("ws_h2");
    const old = await saveCase("ws_h1", investigateFile("t.json", trace));
    const live = await saveCase("ws_h1", investigateFile("t.json", trace));
    const other = await saveCase("ws_h2", investigateFile("t.json", trace));
    for (const [w, id] of [["ws_h1", old], ["ws_h1", live], ["ws_h2", other]]) await logActivity(w, "case-created", `Investigated ${id}`, { caseId: id });
    await expireAt(old, "now() - interval '1 minute'");
    // Decided from the database alone: a fresh run (as after a restart) finds what is due.
    const r = await runHousekeeping();
    expect(r.cases).toBe(1);
    expect(((await q("SELECT id FROM agent_cases ORDER BY id")) as { id: string }[]).map((x) => x.id).sort()).toEqual([live, other].sort());
    expect(((await q("SELECT case_id FROM activity")) as { case_id: string }[]).map((x) => x.case_id).sort()).toEqual([live, other].sort());
    expect((await runHousekeeping()).cases).toBe(0);
  });

  it("expired cases free their workspace's room and are deleted when a new case is saved", async () => {
    await ws("ws_f");
    const size = Buffer.byteLength(JSON.stringify(investigateFile("t.json", trace)));
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(Math.floor(1.5 * size)));
    const first = await saveCase("ws_f", investigateFile("t.json", trace));
    await expect(saveCase("ws_f", investigateFile("t.json", trace))).rejects.toThrow(WorkspaceCasesFull);
    await expireAt(first, "now() - interval '1 second'");
    await saveCase("ws_f", investigateFile("t.json", trace));
    expect(await q("SELECT id FROM agent_cases WHERE id = $1", [first])).toHaveLength(0);
  });

  it("cases saved before retention existed are given 48 hours from creation by the migration", async () => {
    await ws("ws_m");
    await q("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, created_at) VALUES ('case_legacy', 'ws_m', 's', 'k', 'x', '{}', now() - interval '50 hours')");
    await q("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, created_at) VALUES ('case_recent', 'ws_m', 's', 'k', 'x', '{}', now() - interval '1 hour')");
    const { SCHEMA } = await import("@/lib/db/schema");
    for (const sql of SCHEMA) await q(sql); // idempotent re-run, as at every cold start
    const rows = (await q("SELECT id, retention, expires_at > now() AS live FROM agent_cases ORDER BY id")) as { id: string; retention: string; live: boolean }[];
    expect(rows).toEqual([
      { id: "case_legacy", retention: "free", live: false },
      { id: "case_recent", retention: "free", live: true },
    ]);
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

  it("a full workspace refuses new cases with a clear error and never touches another workspace", async () => {
    await ws("ws_w");
    await ws("ws_x");
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(Math.floor(3.5 * size)));
    const other = await saveCase("ws_x", c());
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await saveCase("ws_w", c()));
    await expect(saveCase("ws_w", c())).rejects.toThrow(WorkspaceCasesFull);
    expect((await listCases("ws_w")).map((x) => x.id).sort()).toEqual([...ids].sort());
    expect(await getCase("ws_x", other)).toBeTruthy();
    expect(await saveCase("ws_x", c())).toBeTruthy(); // the other workspace still has room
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
    const one = await Promise.allSettled(Array.from({ length: 6 }, () => saveCase("ws_one", c())));
    expect(one.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(one.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof WorkspaceCasesFull)).toBe(true);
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
    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", "");
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", "1000");
    expect(await importExecutionAction({}, upload("trace.json", trace))).toMatchObject({ error: expect.stringMatching(/workspace already holds as many saved investigations/) });
    expect(await q("SELECT * FROM agent_cases")).toHaveLength(0);
  });

  it("an upload creates the workspace and the case; the raw file is not stored", async () => {
    await expect(importExecutionAction({}, upload("trace.json", trace))).rejects.toMatchObject({ to: expect.stringMatching(/^\/app\/cases\/case_/) });
    const [row] = (await q("SELECT report FROM agent_cases")) as { report: unknown }[];
    expect(JSON.stringify(row.report)).not.toContain("resourceSpans");
    const [a] = (await q("SELECT a.case_id, c.id FROM activity a JOIN agent_cases c ON c.id = a.case_id WHERE a.kind = 'case-created'")) as unknown[];
    expect(a).toBeTruthy(); // linked to its case, so it is deleted with it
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
