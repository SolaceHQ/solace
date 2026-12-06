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
const { FREE_CASE_RETENTION_HOURS, MAX_CASE_RETENTION_HOURS, RETENTION_TIERS, retentionWindow, caseRetentionFor } = await import("./caseRetention");
/** Save (completed now) and return the id. */
const saveCase = async (w: string, c: Parameters<typeof save>[1]) => (await save(w, c, new Date())).id;
/** Every stored case id, sorted. */
const allIds = async () => ((await q("SELECT id FROM agent_cases ORDER BY id")) as { id: string }[]).map((r) => r.id);
/** Insert n already-expired cases in a workspace directly (a backlog). */
const backlog = (w: string, n: number) =>
  q(
    `INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes, retention, completed_at, expires_at)
     SELECT 'case_old_' || g, $1, 's', 'k', 'x', '{}', 2, 'free', now() - interval '49 hours', now() - interval '1 hour' FROM generate_series(1, $2::int) g`,
    [w, n],
  );
/** Simulate 49 hours passing for one case: it completed 49 hours ago, so it expired an hour ago. */
const expire = (id: string) => q("UPDATE agent_cases SET completed_at = now() - interval '49 hours', expires_at = now() - interval '1 hour' WHERE id = $1", [id]);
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
    await expect(saveCase("ws_c", c)).rejects.toThrow(/as many saved investigations as it can .* earliest one is deleted in 4[78] h \d\d min/);
    expect(await listCases("ws_c", 100)).toHaveLength(MAX_CASES_PER_WORKSPACE);
  });
});

describe("48-hour retention", () => {
  it("expiry is exactly 48 hours after the investigation completed, not when it started", async () => {
    await ws("ws_r");
    const c = investigateFile("t.json", trace, "2026-12-06T08:00:00.000Z"); // started (case built) earlier
    const completed = new Date(Date.now() - 90_000); // completed 90 s ago, saved now
    const { id, completedAt, expiresAt } = await save("ws_r", c, completed);
    expect(completedAt).toBe(completed.toISOString());
    expect(new Date(expiresAt).getTime() - completed.getTime()).toBe(48 * 3_600_000);
    expect(FREE_CASE_RETENTION_HOURS).toBe(48);
    expect(await getCase("ws_r", id)).toMatchObject({ retention: "free", completedAt, expiresAt });
    expect((await listCases("ws_r"))[0]).toMatchObject({ id, retention: "free", completedAt, expiresAt });
  });

  it("a completion time in the future is clamped to now, so it can never lengthen retention", async () => {
    await ws("ws_fut");
    const { completedAt, expiresAt } = await save("ws_fut", investigateFile("t.json", trace), new Date(Date.now() + 30 * 86_400_000));
    expect(new Date(completedAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(new Date(expiresAt).getTime() - new Date(completedAt).getTime()).toBe(48 * 3_600_000);
  });

  it("an expired case is never returned, even before it is deleted", async () => {
    await ws("ws_e");
    const id = await saveCase("ws_e", investigateFile("t.json", trace));
    await expire(id);
    expect(await getCase("ws_e", id)).toBeNull();
    expect(await listCases("ws_e")).toHaveLength(0);
    expect(await allIds()).toEqual([id]); // still stored, but unreachable
  });

  it("housekeeping deletes expired cases and their activity entries, and nothing else", async () => {
    await ws("ws_h1");
    await ws("ws_h2");
    const old = await saveCase("ws_h1", investigateFile("t.json", trace));
    const live = await saveCase("ws_h1", investigateFile("t.json", trace));
    const other = await saveCase("ws_h2", investigateFile("t.json", trace));
    for (const [w, id] of [["ws_h1", old], ["ws_h1", live], ["ws_h2", other]]) await logActivity(w, "case-created", `Investigated ${id}`, { caseId: id });
    await expire(old);
    // Decided from the database alone: a fresh run (as after a restart) finds what is due.
    const r = await runHousekeeping();
    expect(r.cases).toBe(1);
    expect(await allIds()).toEqual([live, other].sort());
    expect(((await q("SELECT case_id FROM activity")) as { case_id: string }[]).map((x) => x.case_id).sort()).toEqual([live, other].sort());
    expect((await runHousekeeping()).cases).toBe(0);
  });

  it("a backlog far larger than one batch is fully deleted, and a run cut short is continued by the next", async () => {
    await ws("ws_b");
    const live = await saveCase("ws_b", investigateFile("t.json", trace));
    await backlog("ws_b", 4_600);
    // One normal run drains it batch after batch (2,000 per batch).
    expect((await runHousekeeping()).cases).toBe(4_600);
    expect(await allIds()).toEqual([live]);
    // With no time budget a run stops after one batch; the next ones continue until nothing is left.
    await backlog("ws_b", 4_600);
    const per: number[] = [];
    for (let i = 0; i < 5; i++) per.push((await runHousekeeping(new Date(), { budgetMs: 0 })).cases);
    expect(per).toEqual([2_000, 2_000, 600, 0, 0]);
    expect(await allIds()).toEqual([live]);
  });

  it("a save with a backlog of expired cases succeeds; expired ones never count, and later runs remove the rest", async () => {
    await ws("ws_s");
    await backlog("ws_s", 1_200);
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", "100000"); // the backlog would exceed it if it counted
    const id = await saveCase("ws_s", investigateFile("t.json", trace));
    expect(Number(((await q("SELECT count(*) AS n FROM agent_cases")) as { n: string }[])[0].n)).toBe(1 + 700); // 500 deleted under the save lock
    expect((await runHousekeeping()).cases).toBe(700);
    expect(await allIds()).toEqual([id]);
  });

  it("expired cases free their workspace's room and are deleted when a new case is saved", async () => {
    await ws("ws_f");
    const size = Buffer.byteLength(JSON.stringify(investigateFile("t.json", trace)));
    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(Math.floor(1.5 * size)));
    const first = await saveCase("ws_f", investigateFile("t.json", trace));
    await expect(saveCase("ws_f", investigateFile("t.json", trace))).rejects.toThrow(/deleted in 4[78] h \d\d min/);
    await expire(first);
    await saveCase("ws_f", investigateFile("t.json", trace));
    expect(await q("SELECT id FROM agent_cases WHERE id = $1", [first])).toHaveLength(0);
  });
});

describe("retention is always bounded", () => {
  it("every tier is explicit, a whole number of hours and at most 7 days; there is no unlimited tier", () => {
    expect(RETENTION_TIERS).toEqual({ free: 48, "extended-3d": 72, "extended-7d": 168 });
    expect(MAX_CASE_RETENTION_HOURS).toBe(168);
    for (const t of Object.keys(RETENTION_TIERS) as (keyof typeof RETENTION_TIERS)[]) expect(retentionWindow(t).hours).toBeLessThanOrEqual(MAX_CASE_RETENTION_HOURS);
    expect(() => retentionWindow("permanent" as never)).toThrow(/Invalid retention tier/);
  });

  it("new cases get the free tier today", async () => {
    expect(await caseRetentionFor("ws_any")).toEqual({ tier: "free", hours: 48 });
  });

  it("the database refuses a missing, unlimited or over-long expiry, whatever the code does", async () => {
    await ws("ws_db");
    const id = await saveCase("ws_db", investigateFile("t.json", trace));
    await expect(q("UPDATE agent_cases SET expires_at = NULL WHERE id = $1", [id])).rejects.toThrow();
    await expect(q("UPDATE agent_cases SET expires_at = completed_at + interval '169 hours' WHERE id = $1", [id])).rejects.toThrow(/agent_cases_retention_bounded/);
    await expect(q("UPDATE agent_cases SET expires_at = 'infinity' WHERE id = $1", [id])).rejects.toThrow(/agent_cases_retention_bounded/);
    await expect(q("UPDATE agent_cases SET completed_at = NULL WHERE id = $1", [id])).rejects.toThrow();
    // A future 7-day extension, recomputed from completion, is accepted.
    await q("UPDATE agent_cases SET retention = 'extended-7d', expires_at = completed_at + interval '168 hours' WHERE id = $1", [id]);
    expect(await getCase("ws_db", id)).toMatchObject({ retention: "extended-7d" });
  });
});

describe("full workspace or service never deletes a live investigation", () => {
  const snapshot = async () => (await q("SELECT id, workspace_id, bytes, completed_at, expires_at FROM agent_cases ORDER BY id")) as unknown[];

  it("refused saves at the 50-case limit, the workspace byte limit and the global limit leave every live case untouched", async () => {
    for (const w of ["ws_n1", "ws_n2", "ws_n3"]) await ws(w);
    const c = investigateFile("t.json", trace);
    const size = Buffer.byteLength(JSON.stringify(c));
    for (let i = 0; i < MAX_CASES_PER_WORKSPACE; i++) await saveCase("ws_n1", c);
    let before = await snapshot();
    await expect(saveCase("ws_n1", c)).rejects.toThrow(WorkspaceCasesFull);
    expect(await snapshot()).toEqual(before);

    vi.stubEnv("SOLACE_CASES_WORKSPACE_BYTES", String(2 * size + 10));
    await saveCase("ws_n2", c);
    await saveCase("ws_n2", c);
    before = await snapshot();
    await expect(saveCase("ws_n2", c)).rejects.toThrow(WorkspaceCasesFull);
    expect(await snapshot()).toEqual(before);

    vi.stubEnv("SOLACE_CASES_GLOBAL_BYTES", String(MAX_CASES_PER_WORKSPACE * size + 2 * size + 10));
    before = await snapshot();
    await expect(saveCase("ws_n3", c)).rejects.toThrow(CaseStorageFull);
    expect(await snapshot()).toEqual(before);
    expect(await listCases("ws_n1", 100)).toHaveLength(MAX_CASES_PER_WORKSPACE);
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
