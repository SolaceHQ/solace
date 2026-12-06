import { beforeEach, describe, expect, it, vi } from "vitest";

/** The daily scheduled clean-up: drains everything due with the cron secret, behaves like a page load without it. */
const { db, resetDbForTests } = await import("@/lib/db");
const { resetHousekeepingForTests } = await import("@/lib/ingest/retention");
const { GET } = await import("./route");

const q = async (sql: string, p: unknown[] = []) => (await db()).query(sql, p);
const count = async () => Number(((await q("SELECT count(*) AS n FROM agent_cases")) as { n: string }[])[0].n);
const call = (auth?: string) => GET(new Request("http://solace.test/api/cron/housekeeping", { headers: auth ? { authorization: auth } : {} }));

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("SOLACE_DB", "memory");
  vi.stubEnv("DATABASE_URL", "");
  await resetDbForTests();
  resetHousekeepingForTests();
  await q("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_k', 'h', now() + interval '30 days')");
  await q(
    `INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes, retention, completed_at, expires_at)
     SELECT 'case_old_' || g, 'ws_k', 's', 'k', 'x', '{}', 2, 'free', now() - interval '49 hours', now() - interval '1 hour' FROM generate_series(1, 5000) g`,
  );
  await q("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, bytes, retention, completed_at, expires_at) VALUES ('case_live', 'ws_k', 's', 'k', 'x', '{}', 2, 'free', now(), now() + interval '48 hours')");
});

describe("GET /api/cron/housekeeping", () => {
  it("with the cron secret: deletes every expired case, keeps the live one, and reports what it did", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-test-secret");
    const res = await call("Bearer a-long-random-test-secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, mode: "scheduled", deleted: { cases: 5000 }, drained: true });
    expect(await count()).toBe(1);
  });

  it("without the secret (none configured, missing or wrong): the same throttled run a page load triggers, no details", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-test-secret");
    const wrong = await call("Bearer nope");
    expect(await wrong.json()).toEqual({ ok: true, mode: "opportunistic" });
    expect(await count()).toBe(1); // the opportunistic run also drains what is due
    await q("UPDATE agent_cases SET completed_at = now() - interval '49 hours', expires_at = now() - interval '1 hour' WHERE id = 'case_live'");
    expect(await (await call()).json()).toEqual({ ok: true, mode: "opportunistic" });
    expect(await count()).toBe(1); // throttled: at most once per 10 minutes per instance
    vi.stubEnv("CRON_SECRET", "");
    expect(await (await call("Bearer ")).json()).toEqual({ ok: true, mode: "opportunistic" });
  });
});
