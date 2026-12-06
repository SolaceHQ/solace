/**
 * Storage limits for saved investigations against a REAL Postgres with parallel pooled connections
 * (the embedded test database has one connection, so it cannot show lock behaviour between them).
 *
 * Skipped unless SOLACE_TEST_PG_URL is set. Run with: scripts/test-postgres.sh (starts and deletes a
 * throwaway local cluster). Never point it at a database you care about: it truncates every table.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDbForTests, db } from "@/lib/db";
import { CaseStorageFull, saveCase, WorkspaceCasesFull } from "./cases";
import { investigateFile } from "./investigate";

const PG = process.env.SOLACE_TEST_PG_URL;
const suite = PG ? describe : describe.skip;
const ENV = { ...process.env };

const trace = readFileSync(join(__dirname, "..", "agents", "__imports__", "langgraph.otlp.json"), "utf8");
const c = () => investigateFile("t.json", trace);
const size = Buffer.byteLength(JSON.stringify(c()));
const total = async (where = "", p: unknown[] = []) => Number((await (await db()).query<{ b: string }>(`SELECT COALESCE(sum(bytes), 0) AS b FROM agent_cases ${where}`, p))[0].b);
const wss = ["ws_pgc_1", "ws_pgc_2", "ws_pgc_3", "ws_pgc_4"];

suite("real Postgres: case storage limits under concurrency", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = PG;
    delete process.env.SOLACE_DB;
    await closeDbForTests();
    await db(); // migrates
  });
  afterAll(async () => {
    await closeDbForTests();
    process.env = { ...ENV };
  });
  beforeEach(async () => {
    delete process.env.SOLACE_CASES_GLOBAL_BYTES;
    delete process.env.SOLACE_CASES_WORKSPACE_BYTES;
    const d = await db();
    await d.query("TRUNCATE workspaces CASCADE");
    for (const id of wss) await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [id, `hash-${id}`]);
  });

  it("parallel saves across workspaces never exceed the global limit", async () => {
    process.env.SOLACE_CASES_GLOBAL_BYTES = String(5 * size + 10);
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => saveCase(wss[i % 4], c())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof CaseStorageFull)).toBe(true);
    expect(await total()).toBeLessThanOrEqual(5 * size + 10);
  });

  it("parallel saves into one workspace never exceed its limit, and other workspaces are untouched", async () => {
    await saveCase(wss[1], c());
    process.env.SOLACE_CASES_WORKSPACE_BYTES = String(3 * size + 10);
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => saveCase(wss[0], c())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof WorkspaceCasesFull)).toBe(true);
    expect(await total("WHERE workspace_id = $1", [wss[0]])).toBeLessThanOrEqual(3 * size + 10);
    expect(await total("WHERE workspace_id = $1", [wss[1]])).toBe(size);
  });

  it("expired cases stop counting at once; parallel saves reuse their room exactly once", async () => {
    process.env.SOLACE_CASES_GLOBAL_BYTES = String(4 * size + 10);
    for (let i = 0; i < 4; i++) await saveCase(wss[i], c());
    await expect(saveCase(wss[0], c())).rejects.toThrow(CaseStorageFull);
    // Two of the four expire (no housekeeping has run): exactly two of many parallel saves fit.
    await (await db()).query("UPDATE agent_cases SET expires_at = now() - interval '1 second' WHERE workspace_id = ANY($1::text[])", [[wss[0], wss[1]]]);
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => saveCase(wss[i % 4], c())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await total()).toBeLessThanOrEqual(4 * size + 10);
    expect(await total("WHERE expires_at <= now()")).toBe(0); // the expired ones were deleted under the lock
  });
});
