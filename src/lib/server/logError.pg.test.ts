/**
 * Errors from a REAL Postgres through the production `pg` driver (which fills detail, hint, where and
 * the query position with input) log no input. Skipped unless SOLACE_TEST_PG_URL is set; run with
 * scripts/test-postgres.sh. Creates nothing: every statement fails before touching a table.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDbForTests, db } from "@/lib/db";
import { describeError, logError } from "./logError";

const PG = process.env.SOLACE_TEST_PG_URL;
const suite = PG ? describe : describe.skip;
const ENV = { ...process.env };
const CANARIES = ["hunter2", "s3cretPw", "acme-corp", "alice@example.com", "diary"];

suite("real Postgres: error logs carry no input", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = PG;
    delete process.env.SOLACE_DB;
    await closeDbForTests();
    await db();
  });
  afterAll(async () => {
    await closeDbForTests();
    process.env = { ...ENV };
  });

  const CASES: { label: string; sql: string; params?: unknown[]; code: RegExp }[] = [
    { label: "a quoted value containing a quote", sql: `SELECT 'abc"def hunter2'::uuid`, code: /^22/ },
    { label: "a JSON value", sql: `SELECT '{"note":"my diary","pw": s3cretPw}'::json`, code: /^22/ },
    { label: "a bound parameter", sql: "SELECT $1::int", params: ["hunter2 alice@example.com"], code: /^22/ },
    { label: "a raised exception with input in message, detail and hint", sql: "DO $$ BEGIN RAISE EXCEPTION 'login hunter2 at acme-corp' USING DETAIL = 's3cretPw', HINT = 'alice@example.com'; END $$", code: /^P0001$/ },
  ];

  it.each(CASES)("$label", async ({ sql, params = [], code }) => {
    const e = await (await db()).query(sql, params).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    // The raw error does carry the input (so the check below is meaningful) ...
    const raw = e as Error & { detail?: string; hint?: string };
    expect(`${raw.message} ${raw.detail} ${raw.hint}`).toMatch(/hunter2|s3cretPw|diary/);
    // ... and the log does not.
    const s = describeError(e);
    expect(s.name).toBe("error");
    expect(s.code).toMatch(code);
    expect(Object.keys(s).every((k) => ["name", "code", "severity", "constraint", "table", "column", "routine"].includes(k))).toBe(true);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    logError("[pg] failed", e);
    const line = err.mock.calls.flat().map(String).join(" ");
    err.mockRestore();
    for (const c of CANARIES) expect(line).not.toContain(c);
  });
});
