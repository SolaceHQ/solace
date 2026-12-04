/**
 * Concurrency and transaction tests against a REAL Postgres with parallel pooled connections, through
 * the hosted-database code path (DATABASE_URL, `pg` pool). The embedded database used by the other
 * tests has a single connection, so it cannot show lock behaviour between connections.
 *
 * Skipped unless SOLACE_TEST_PG_URL is set. Run with: scripts/test-postgres.sh (starts and deletes a
 * throwaway local cluster). Never point it at a database you care about: it truncates every table.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDbForTests, db } from "@/lib/db";
import { resetThrottleForTests } from "@/lib/security/throttle";
import { drainDeferredForTests, setDeferModeForTests } from "@/lib/server/defer";
import { createKey, listKeys, KeyLimitReached } from "./keys";
import { failIngestAtForTests, handleIngest, resetIngestStateForTests } from "./service";
import { resetHousekeepingForTests } from "./retention";
import { listRuns } from "./runs";
import { INGEST_SCHEMA, type IngestResult } from "./contract";
import { ingestLimits } from "./limits";

const PG = process.env.SOLACE_TEST_PG_URL;
const suite = PG ? describe : describe.skip;
const ENV = { ...process.env };

let idSeq = 0;
const eid = () => `pge${String(idSeq++).padStart(8, "0")}`;
const T0 = Date.now() - 60_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const CAPTURE_OFF = { inputs: false, outputs: false, errors: false, messages: false };
const envelope = (events: Record<string, unknown>[]) => ({ schema: INGEST_SCHEMA, sdk: { name: "solace-python", version: "0.1.0" }, sent_at: new Date().toISOString(), capture: CAPTURE_OFF, events });

function run(runId: string, tools = 3) {
  let seq = 0;
  const e = (x: Record<string, unknown>) => ({ event_id: eid(), run_id: runId, seq: seq++, ...x });
  const out = [e({ type: "run.start", ts: at(0), name: runId, agent: "pg-agent" })];
  for (let i = 0; i < tools; i++) {
    out.push(e({ type: "tool.start", ts: at(1 + 2 * i), span_id: `s${i}`, tool: "bash", kind: "shell" }));
    out.push(e({ type: "tool.end", ts: at(2 + 2 * i), span_id: `s${i}`, status: "succeeded" }));
  }
  out.push(e({ type: "run.end", ts: at(2 + 2 * tools), status: "succeeded" }));
  return out;
}

async function post(key: string, body: unknown, client: string): Promise<{ status: number; body: IngestResult & { error?: { code: string } } }> {
  const res = await handleIngest(
    new Request("http://solace.test/api/v1/ingest", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-vercel-forwarded-for": client },
    }),
  );
  return { status: res.status, body: (await res.json()) as never };
}

const count = async (sql: string, params: unknown[] = []) => Number((await (await db()).query<{ n: string }>(sql, params))[0].n);

let ws: string;
let key: string;

suite("real Postgres: transactions and concurrency (parallel connections)", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = PG;
    delete process.env.SOLACE_DB;
    await closeDbForTests();
    await db(); // migrates
  });
  afterAll(async () => {
    await drainDeferredForTests();
    await closeDbForTests();
    process.env = { ...ENV };
  });
  beforeEach(async () => {
    process.env.SOLACE_INGEST_ENABLED = "1";
    process.env.SOLACE_INGEST_WORKSPACES = "*";
    delete process.env.SOLACE_INGEST_WORKSPACE_EVENTS;
    delete process.env.SOLACE_INGEST_MAX_RUN_EVENTS;
    await drainDeferredForTests();
    const d = await db();
    await d.query("TRUNCATE workspaces, ingest_global_usage CASCADE");
    resetThrottleForTests();
    resetIngestStateForTests();
    resetHousekeepingForTests();
    setDeferModeForTests("run");
    ws = `ws_pg_${Math.random().toString(36).slice(2, 10)}`;
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [ws, `hash-${ws}`]);
    key = (await createKey(ws, "pg")).secret;
  });

  it("the connection is a real multi-connection Postgres", async () => {
    const [{ v }] = await (await db()).query<{ v: string }>("SELECT current_setting('server_version') AS v");
    expect(Number(v.split(".")[0])).toBeGreaterThanOrEqual(13);
    // Five concurrent sleeps finish in about one sleep's time only if they run on separate connections.
    const t = Date.now();
    await Promise.all(Array.from({ length: 5 }, async () => (await db()).query("SELECT pg_sleep(0.3)")));
    expect(Date.now() - t).toBeLessThan(1_200);
  });

  it("concurrent batches never store more than the workspace event quota", async () => {
    process.env.SOLACE_INGEST_WORKSPACE_EVENTS = "30";
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => post(key, envelope(run(`q-${i}`)), `198.51.100.${i}`)));
    await drainDeferredForTests();
    expect(results.every((r) => r.status === 200)).toBe(true);
    const accepted = results.reduce((n, r) => n + r.body.accepted, 0);
    expect(accepted).toBe(30);
    expect(await count("SELECT count(*) AS n FROM ingest_events WHERE workspace_id = $1", [ws])).toBe(30);
    expect(await count("SELECT sum(accepted_events) AS n FROM ingest_keys WHERE workspace_id = $1", [ws])).toBe(30);
    expect(await count("SELECT sum(events_accepted) AS n FROM ingest_usage WHERE workspace_id = $1", [ws])).toBe(30);
  });

  it("concurrent batches for one run never exceed the per-run limit, and the run counter matches", async () => {
    process.env.SOLACE_INGEST_MAX_RUN_EVENTS = "12";
    const events = run("one", 15); // 32 events in 8 concurrent slices
    await Promise.all(Array.from({ length: 8 }, (_, i) => post(key, envelope(events.slice(i * 4, i * 4 + 4)), `198.51.100.${i}`)));
    await drainDeferredForTests();
    expect(await count("SELECT count(*) AS n FROM ingest_events WHERE run_id = 'one'")).toBe(12);
    expect((await listRuns(ws))[0].events).toBe(12);
  });

  it("the same batch sent concurrently is stored once; the others are acknowledged as duplicates", async () => {
    const events = run("same");
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => post(key, envelope(events), `198.51.100.${i}`)));
    await drainDeferredForTests();
    expect(results.reduce((n, r) => n + r.body.accepted, 0)).toBe(events.length);
    expect(results.reduce((n, r) => n + r.body.duplicates, 0)).toBe(events.length * 5);
    expect((await listRuns(ws))[0]).toMatchObject({ events: events.length, state: "ended" });
    const [k] = await (await db()).query<{ a: string; d: string }>("SELECT accepted_events AS a, duplicate_events AS d FROM ingest_keys WHERE workspace_id = $1", [ws]);
    expect([Number(k.a), Number(k.d)]).toEqual([events.length, events.length * 5]);
    expect(await count("SELECT count(*) AS n FROM investigations WHERE workspace_id = $1", [ws])).toBe(1);
  });

  it("concurrent key creation never exceeds the active-key limit", async () => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => createKey(ws, `k${i}`)));
    const max = ingestLimits().maxActiveKeys; // 3: one exists, so two more
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(max - 1);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof KeyLimitReached)).toHaveLength(20 - (max - 1));
    expect((await listKeys(ws)).filter((k) => !k.revokedAt)).toHaveLength(max);
  });

  it("a failed transaction is rolled back and its connection returned to the pool", async () => {
    failIngestAtForTests("before-commit");
    // More failures than the pool has connections: a leaked connection would make later requests hang.
    for (let i = 0; i < 12; i++) expect((await post(key, envelope(run(`fail-${i}`)), `198.51.100.${i}`)).status).toBe(500);
    expect(await count("SELECT count(*) AS n FROM ingest_events")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM ingest_runs")).toBe(0);
    expect(await count("SELECT sum(accepted_events) AS n FROM ingest_keys WHERE workspace_id = $1", [ws])).toBe(0);
    failIngestAtForTests(null);
    const ok = await post(key, envelope(run("after")), "198.51.100.99");
    expect(ok.body).toMatchObject({ accepted: 8, duplicates: 0 });
  });

  it("different workspaces ingest in parallel (the lock is per workspace)", async () => {
    const d = await db();
    const others = await Promise.all(
      Array.from({ length: 4 }, async (_, i) => {
        const id = `${ws}_o${i}`;
        await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `hash-${id}`]);
        return { id, key: (await createKey(id, "o")).secret };
      }),
    );
    const results = await Promise.all(others.map((o, i) => post(o.key, envelope(run(`par-${i}`)), `198.51.100.${i}`)));
    await drainDeferredForTests();
    expect(results.map((r) => r.body.accepted)).toEqual([8, 8, 8, 8]);
    for (const o of others) expect(await count("SELECT count(*) AS n FROM ingest_events WHERE workspace_id = $1", [o.id])).toBe(8);
  });
});
