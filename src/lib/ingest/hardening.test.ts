/**
 * Regression tests for the production-beta hardening (transactions, races, post-response builds).
 * Runs on the embedded database. The same scenarios against a real multi-connection Postgres are in
 * concurrency.pg.test.ts (scripts/test-postgres.sh).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db, resetDbForTests } from "@/lib/db";
import { resetThrottleForTests } from "@/lib/security/throttle";
import { drainDeferredForTests, releaseDeferredForTests, setDeferModeForTests } from "@/lib/server/defer";
import { listInvestigations, overviewMetrics } from "@/lib/workspace/service";
import { createKey, listKeys, KeyLimitReached } from "./keys";
import { failIngestAtForTests, handleIngest, resetIngestStateForTests } from "./service";
import { resetHousekeepingForTests } from "./retention";
import { buildPendingRuns, listRuns } from "./runs";
import { INGEST_SCHEMA, type IngestResult } from "./contract";
import { ingestLimits } from "./limits";

const ENV = { ...process.env };
let wsSeq = 0;
async function newWorkspace() {
  const id = `ws_hard${wsSeq++}`;
  await (await db()).query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `hash-${id}`]);
  return id;
}
let idSeq = 0;
const eid = () => `hev${String(idSeq++).padStart(8, "0")}`;
const T0 = Date.now() - 60_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const CAPTURE_OFF = { inputs: false, outputs: false, errors: false, messages: false };
const envelope = (events: Record<string, unknown>[]) => ({ schema: INGEST_SCHEMA, sdk: { name: "solace-python", version: "0.1.0" }, sent_at: new Date().toISOString(), capture: CAPTURE_OFF, events });

type Res = { status: number; body: IngestResult & { error?: { code: string; retryAfterSeconds?: number } } };
async function post(key: string, body: unknown, client = "203.0.113.7", wait = true): Promise<Res> {
  const res = await handleIngest(
    new Request("http://solace.test/api/v1/ingest", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-vercel-forwarded-for": client },
    }),
  );
  const out = { status: res.status, body: (await res.json()) as Res["body"] };
  // Deferred work (report builds, housekeeping) runs after the response; wait for it unless held or dropped.
  if (wait) await drainDeferredForTests();
  return out;
}

/** A complete run: start, n tool calls, end. */
function run(runId: string, tools = 2, agent: string | null = "builder") {
  let seq = 0;
  const e = (x: Record<string, unknown>) => ({ event_id: eid(), run_id: runId, seq: seq++, ...x });
  const out = [e({ type: "run.start", ts: at(0), name: `run ${runId}`, ...(agent ? { agent } : {}) })];
  for (let i = 0; i < tools; i++) {
    out.push(e({ type: "tool.start", ts: at(1 + 2 * i), span_id: `s${i}`, tool: "bash", kind: "shell" }));
    out.push(e({ type: "tool.end", ts: at(2 + 2 * i), span_id: `s${i}`, status: i === 0 ? "failed" : "succeeded", ...(i === 0 ? { exit_code: 1 } : {}) }));
  }
  out.push(e({ type: "run.end", ts: at(2 + 2 * tools), status: "failed" }));
  return out;
}

async function snapshot(ws: string) {
  const d = await db();
  const [ev] = await d.query<{ n: number }>("SELECT count(*)::int AS n FROM ingest_events WHERE workspace_id = $1", [ws]);
  const [runs] = await d.query<{ n: number }>("SELECT count(*)::int AS n FROM ingest_runs WHERE workspace_id = $1", [ws]);
  const [k] = await d.query<{ a: number; d: number; r: number }>("SELECT sum(accepted_events)::int AS a, sum(duplicate_events)::int AS d, sum(rejected_events)::int AS r FROM ingest_keys WHERE workspace_id = $1", [ws]);
  const [u] = await d.query<{ a: number | null; b: number | null }>("SELECT sum(events_accepted)::int AS a, sum(bytes)::int AS b FROM ingest_usage WHERE workspace_id = $1", [ws]);
  const [eb] = await d.query<{ b: number | null }>("SELECT sum(bytes)::int AS b FROM ingest_events WHERE workspace_id = $1", [ws]);
  return { events: ev.n, runs: runs.n, keyAccepted: k.a, keyDuplicates: k.d, keyRejected: k.r, usageAccepted: u.a ?? 0, usageBytes: u.b ?? 0, eventBytes: eb.b ?? 0 };
}

let ws: string;
let key: string;
beforeEach(async () => {
  process.env.SOLACE_DB = "memory";
  process.env.SOLACE_INGEST_ENABLED = "1";
  process.env.SOLACE_INGEST_WORKSPACES = "*";
  await resetDbForTests();
  resetThrottleForTests();
  resetIngestStateForTests();
  resetHousekeepingForTests();
  setDeferModeForTests("run");
  ws = await newWorkspace();
  key = (await createKey(ws, "test")).secret;
});
afterEach(async () => {
  setDeferModeForTests("run");
  await drainDeferredForTests();
  failIngestAtForTests(null);
  process.env = { ...ENV };
});

describe("P0-1: an ingest batch is written completely or not at all", () => {
  for (const point of ["after-events", "after-runs", "after-key-counters", "before-commit"] as const) {
    it(`a failure ${point} leaves no events, run, counters or usage behind, and the retry is accepted as new`, async () => {
      const events = run("tx-run");
      const before = await snapshot(ws);
      failIngestAtForTests(point);
      const failed = await post(key, envelope(events));
      expect(failed.status).toBe(500);
      expect(failed.body.error?.code).toBe("INTERNAL");
      expect(failed.body.error?.retryAfterSeconds).toBeGreaterThan(0);
      await drainDeferredForTests();
      expect(await snapshot(ws)).toEqual(before);
      expect(await listRuns(ws)).toEqual([]);

      failIngestAtForTests(null);
      const ok = await post(key, envelope(events));
      await drainDeferredForTests();
      expect(ok.status).toBe(200);
      // Not duplicates: nothing of the failed attempt was kept.
      expect(ok.body).toMatchObject({ accepted: events.length, duplicates: 0, rejected: [] });
      const after = await snapshot(ws);
      expect(after).toMatchObject({ events: events.length, runs: 1, keyAccepted: events.length, keyDuplicates: 0, usageAccepted: events.length });
      expect(after.usageBytes).toBe(after.eventBytes);
      expect((await listRuns(ws))[0]).toMatchObject({ events: events.length, state: "ended" });
      expect((await listInvestigations(ws)).filter((i) => i.source === "sdk")).toHaveLength(1);
    });
  }

  it("counters stay equal to what is stored across mixed accepted, duplicate and rejected batches", async () => {
    const a = run("mix-a");
    await post(key, envelope(a.slice(0, 3)));
    await post(key, envelope([...a.slice(0, 3), ...a.slice(3), { event_id: "bad", run_id: "mix-a", seq: 99, ts: "not a date", type: "run.start" }]));
    await drainDeferredForTests();
    const s = await snapshot(ws);
    expect(s.events).toBe(a.length);
    expect(s.keyAccepted).toBe(a.length);
    expect(s.keyDuplicates).toBe(3);
    expect(s.keyRejected).toBe(1);
    expect(s.usageAccepted).toBe(a.length);
    expect(s.usageBytes).toBe(s.eventBytes);
  });
});

describe("P0-2: quotas hold under concurrent requests", () => {
  it("concurrent batches never store more than the workspace event quota", async () => {
    process.env.SOLACE_INGEST_WORKSPACE_EVENTS = "25";
    const batches = Array.from({ length: 8 }, (_, i) => run(`q-${i}`, 3)); // 8 events each, 64 in total
    const results = await Promise.all(batches.map((b, i) => post(key, envelope(b), `198.51.100.${i}`)));
    await drainDeferredForTests();
    const accepted = results.reduce((n, r) => n + r.body.accepted, 0);
    const rejected = results.reduce((n, r) => n + r.body.rejected.filter((x) => x.code === "WORKSPACE_EVENT_QUOTA").length, 0);
    const s = await snapshot(ws);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(s.events).toBe(25);
    expect(accepted).toBe(25);
    expect(accepted + rejected).toBe(64);
    expect(s.keyAccepted).toBe(25);
  });

  it("concurrent batches never store more than the workspace byte quota", async () => {
    const one = run("bytes-probe", 3);
    await post(key, envelope(one));
    const per = (await snapshot(ws)).eventBytes / one.length;
    for (const sql of ["DELETE FROM ingest_events", "DELETE FROM ingest_runs", "DELETE FROM investigations", "UPDATE ingest_keys SET accepted_events = 0", "DELETE FROM ingest_usage"]) await (await db()).query(sql);
    const limit = Math.floor(per * 20);
    process.env.SOLACE_INGEST_WORKSPACE_BYTES = String(limit);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => post(key, envelope(run(`b-${i}`, 3)), `198.51.100.${i}`)));
    await drainDeferredForTests();
    const s = await snapshot(ws);
    expect(s.eventBytes).toBeLessThanOrEqual(limit);
    expect(results.some((r) => r.body.rejected.some((x) => x.code === "WORKSPACE_STORAGE_QUOTA"))).toBe(true);
  });

  it("concurrent batches for one run never exceed the per-run event limit", async () => {
    process.env.SOLACE_INGEST_MAX_RUN_EVENTS = "10";
    const events = run("one-run", 10); // 22 events, sent as 6 concurrent slices
    const slices = [0, 4, 8, 12, 16, 20].map((s) => events.slice(s, s + 4));
    await Promise.all(slices.map((b, i) => post(key, envelope(b), `198.51.100.${i}`)));
    await drainDeferredForTests();
    const [{ n }] = await (await db()).query<{ n: number }>("SELECT count(*)::int AS n FROM ingest_events WHERE run_id = 'one-run'");
    expect(n).toBe(10);
    expect((await listRuns(ws))[0].events).toBe(10);
  });

  it("concurrent key creation never exceeds the active-key limit", async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => createKey(ws, `k${i}`)));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const limited = results.filter((r) => r.status === "rejected" && r.reason instanceof KeyLimitReached).length;
    // One key exists already (beforeEach), so the limit (3) allows two more.
    const max = ingestLimits().maxActiveKeys;
    expect(max).toBe(3);
    expect(ok).toBe(max - 1);
    expect(limited).toBe(12 - (max - 1));
    expect((await listKeys(ws)).filter((k) => !k.revokedAt)).toHaveLength(max);
  });
});

describe("P1-7: report builds and housekeeping are off the ingest response path", () => {
  it("the response does not wait for the report build; the report appears once the deferred build runs", async () => {
    setDeferModeForTests("hold");
    const r = await post(key, envelope(run("deferred")), undefined, false);
    expect(r.status).toBe(200);
    expect(r.body.accepted).toBe(6);
    // The response is complete while the build is still held.
    expect((await listRuns(ws))[0]).toMatchObject({ state: "ended", investigationId: null });
    releaseDeferredForTests();
    await drainDeferredForTests();
    expect((await listRuns(ws))[0].investigationId).toMatch(/^inv_/);
  });

  it("when the deferred build is lost, the report is built on the next listing (bounded)", async () => {
    setDeferModeForTests("drop");
    for (let i = 0; i < 4; i++) await post(key, envelope(run(`lost-${i}`)));
    expect((await listRuns(ws)).every((r) => r.investigationId === null)).toBe(true);
    setDeferModeForTests("run");
    expect(await buildPendingRuns(ws, 3)).toBe(3);
    expect(await buildPendingRuns(ws, 3)).toBe(1);
    expect(await buildPendingRuns(ws, 3)).toBe(0);
    expect((await listRuns(ws)).every((r) => r.investigationId !== null)).toBe(true);
  });

  it("a failing deferred build never changes the ingest response", async () => {
    setDeferModeForTests("hold");
    const r = await post(key, envelope(run("will-fail")), undefined, false);
    expect(r.status).toBe(200);
    // Remove the run before the build runs: the build finds nothing and must not throw into anything.
    await (await db()).query("DELETE FROM ingest_runs WHERE run_id = 'will-fail'");
    releaseDeferredForTests();
    await expect(drainDeferredForTests()).resolves.toBeUndefined();
  });
});

describe("P1-5: SDK agents are counted on the overview", () => {
  it("counts distinct SDK agents next to connected OpenHands agents", async () => {
    expect(await overviewMetrics(ws)).toMatchObject({ agentsObserved: 0, sdkAgents: 0, openhandsAgents: 0 });
    await post(key, envelope(run("a1", 1, "builder")));
    await post(key, envelope(run("a2", 1, "builder")));
    await post(key, envelope(run("a3", 1, "reviewer")));
    await post(key, envelope(run("a4", 1, null))); // no agent name: counted once per key, as "unnamed"
    await (await db()).query(
      "INSERT INTO agents (id, workspace_id, name, framework, base_url, secret_enc, status) VALUES ('ag_oh', $1, 'OH', 'openhands', 'https://x', 'v1.c', 'connected'), ('ag_off', $1, 'Off', 'openhands', 'https://x', 'v1.c', 'error')",
      [ws],
    );
    const m = await overviewMetrics(ws);
    expect(m).toMatchObject({ openhandsAgents: 1, sdkAgents: 3, agentsObserved: 4 });
    // SDK investigations are part of the existing totals.
    expect(m.investigations).toBe(4);
  });

  it("another workspace's SDK agents are not counted", async () => {
    const other = await newWorkspace();
    const otherKey = (await createKey(other, "other")).secret;
    await post(otherKey, envelope(run("x1", 1, "elsewhere")));
    expect((await overviewMetrics(ws)).sdkAgents).toBe(0);
    expect((await overviewMetrics(other)).sdkAgents).toBe(1);
  });
});

describe("Beta limits: approved defaults and quota isolation", () => {
  it("the defaults are the owner-approved initial beta limits", () => {
    for (const k of ["SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS", "SOLACE_INGEST_GLOBAL_EVENTS", "SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS", "SOLACE_INGEST_MAX_KEYS"]) delete process.env[k];
    expect(ingestLimits()).toMatchObject({ globalMonthlyRequests: 30_000, globalMaxEvents: 25_000, workspaceDailyRequests: 500, maxActiveKeys: 3, workspaceMaxEvents: 5_000, workspaceMaxBytes: 5_000_000 });
    // The storage ceiling is reachable only when five invited workspaces are each at their own quota.
    const l = ingestLimits();
    expect(l.globalMaxEvents).toBe(5 * l.workspaceMaxEvents);
  });

  it("requests refused by a workspace's daily quota do not use the service's monthly budget", async () => {
    process.env.SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS = "2";
    process.env.SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS = "5";
    const results = [];
    for (let i = 0; i < 10; i++) results.push((await post(key, envelope(run(`daily-${i}`)), `203.0.113.${i + 10}`)).status);
    expect(results.filter((s) => s === 200)).toHaveLength(2);
    expect(results.filter((s) => s === 429)).toHaveLength(8);
    const [{ requests }] = await (await db()).query<{ requests: number }>("SELECT requests::int AS requests FROM ingest_global_usage");
    expect(requests).toBe(2); // only the accepted requests counted towards the monthly budget
    // Another workspace still has the remaining monthly budget.
    const other = await newWorkspace();
    const otherKey = (await createKey(other, "other")).secret;
    expect((await post(otherKey, envelope(run("other-1")), "203.0.113.99")).status).toBe(200);
  });
});
