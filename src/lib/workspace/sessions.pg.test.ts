/**
 * Redemption of transfer links and recovery codes against a REAL Postgres with parallel pooled
 * connections (the embedded test database has one connection, so concurrent redemptions there run one
 * after another and cannot show row-lock behaviour).
 *
 * Skipped unless SOLACE_TEST_PG_URL is set. Run with: scripts/test-postgres.sh (starts and deletes a
 * throwaway local cluster). Never point it at a database you care about: it truncates every table.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDbForTests, db } from "@/lib/db";
import { consumeTransfer, createRecoveryCode, createTransferLink, failRedemptionAfterConsumeForTests, peekTransfer } from "./sessions";

const PG = process.env.SOLACE_TEST_PG_URL;
const suite = PG ? describe : describe.skip;
const ENV = { ...process.env };
const WS = "ws_pgs_1";

const sessions = async () => Number((await (await db()).query<{ n: string }>("SELECT count(*) AS n FROM workspace_sessions WHERE workspace_id = $1", [WS]))[0].n);

suite("real Postgres: redeeming links and codes", () => {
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
    const d = await db();
    await d.query("TRUNCATE workspaces CASCADE");
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ($1, 'hash-pgs', now() + interval '30 days')", [WS]);
  });
  afterEach(() => failRedemptionAfterConsumeForTests(false));

  it.each(["code", "link"] as const)("20 parallel redemptions of one %s create exactly one session", async (kind) => {
    const secret = kind === "code" ? await createRecoveryCode(WS, "wss_creator") : (await createTransferLink(WS, "wss_creator")).token;
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => consumeTransfer(kind, secret, `B${i}`)));
    const winners = results.filter(Boolean);
    expect(winners).toHaveLength(1);
    expect(await sessions()).toBe(1);
    const [s] = await (await db()).query<{ id: string }>("SELECT id FROM workspace_sessions WHERE workspace_id = $1", [WS]);
    expect(s.id).toBe(winners[0]!.sessionId);
  });

  it("parallel redemptions that all fail after consuming leave the code unused and create no session", async () => {
    const code = await createRecoveryCode(WS, "wss_creator");
    failRedemptionAfterConsumeForTests(true);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => consumeTransfer("code", code, "B")));
    // One redemption reaches the fault and rolls back; others may see the code free again and fail the same way.
    expect(results.some((r) => r.status === "rejected")).toBe(true);
    expect(results.every((r) => r.status === "rejected" || r.value === null)).toBe(true);
    expect(await sessions()).toBe(0);
    expect(await peekTransfer("code", code)).toBe(WS);
    failRedemptionAfterConsumeForTests(false);
    expect(await consumeTransfer("code", code, "B")).toMatchObject({ workspaceId: WS });
    expect(await sessions()).toBe(1);
  });

  it("a session INSERT refused by the database rolls back the consumption", async () => {
    const d = await db();
    const code = await createRecoveryCode(WS, "wss_creator");
    await d.query("CREATE OR REPLACE FUNCTION refuse_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'session insert refused'; END $$");
    await d.query("CREATE TRIGGER refuse_session BEFORE INSERT ON workspace_sessions FOR EACH ROW EXECUTE FUNCTION refuse_session()");
    try {
      await expect(consumeTransfer("code", code, "B")).rejects.toThrow("session insert refused");
    } finally {
      await d.query("DROP TRIGGER refuse_session ON workspace_sessions");
      await d.query("DROP FUNCTION refuse_session()");
    }
    expect(await peekTransfer("code", code)).toBe(WS);
    expect(await sessions()).toBe(0);
  });
});
