import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { SCHEMA } from "./schema";
import { SCHEMA_381A8C9 } from "./__fixtures__/schema-381a8c9";
import type { Db } from "./index";
import { resolveToken } from "@/lib/workspace/identity";

/**
 * Migration compatibility: a database created by the production release (381a8c9), holding
 * workspaces, agents, investigations and activity, is migrated by the current schema. Everything must
 * survive unchanged, existing cookies must keep working, and the migration must be safe to run again
 * (every server start runs it) and safe to roll back from.
 */
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function legacyDatabase(): Promise<Db> {
  const pg = new PGlite();
  const d: Db = {
    query: async (sql, params = []) => (await pg.query(sql, params as unknown[])).rows as never,
    transaction: (fn) => pg.transaction((t) => fn({ query: async (sql, params = []) => (await t.query(sql, params as unknown[])).rows as never })),
  };
  for (const s of SCHEMA_381A8C9) await d.query(s);
  await d.query("INSERT INTO workspaces (id, token_hash, created_at, last_seen_at, expires_at) VALUES ('ws_prod', $1, now() - interval '10 days', now() - interval '3 days', now() + interval '20 days')", [sha("prod-cookie")]);
  await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_other', $1, now() + interval '5 days')", [sha("other-cookie")]);
  await d.query("INSERT INTO agents (id, workspace_id, name, framework, base_url, secret_enc, status) VALUES ('ag_1', 'ws_prod', 'Prod agent', 'openhands', 'https://app.all-hands.dev', 'v1.cipher', 'connected')");
  await d.query(
    "INSERT INTO investigations (id, workspace_id, agent_id, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity) VALUES ('inv_1', 'ws_prod', 'ag_1', 'conv-1', 'A conversation', 'completed', 'finished', $1, 12, 2, 'high')",
    [JSON.stringify({ summary: "kept exactly" })],
  );
  await d.query("INSERT INTO activity (id, workspace_id, kind, summary) VALUES ('act_1', 'ws_prod', 'agent-connected', 'Connected')");
  return d;
}

const snapshot = async (d: Db) => ({
  workspaces: await d.query("SELECT id, token_hash, created_at, expires_at FROM workspaces ORDER BY id"),
  agents: await d.query("SELECT * FROM agents ORDER BY id"),
  investigations: await d.query("SELECT id, workspace_id, agent_id, source_ref, name, status, execution_status, report, events_count, findings_count, max_severity, created_at, updated_at FROM investigations ORDER BY id"),
  activity: await d.query("SELECT id, workspace_id, agent_id, investigation_id, kind, summary, at FROM activity ORDER BY id"),
});

describe("migrating a production (381a8c9) database", () => {
  it("is additive: existing rows are unchanged, OpenHands investigations get source NULL", async () => {
    const d = await legacyDatabase();
    const before = await snapshot(d);
    for (const s of SCHEMA) await d.query(s);
    expect(await snapshot(d)).toEqual(before);
    expect(await d.query("SELECT source FROM investigations")).toEqual([{ source: null }]);
    // Existing activity gets case_id NULL (it records no saved agent investigation).
    expect(await d.query("SELECT case_id FROM activity")).toEqual([{ case_id: null }]);
  }, 60_000);

  it("is idempotent: running it again (every cold start does) changes nothing", async () => {
    const d = await legacyDatabase();
    for (const s of SCHEMA) await d.query(s);
    const once = { ...(await snapshot(d)), sessions: await d.query("SELECT * FROM workspace_sessions ORDER BY id") };
    for (const s of SCHEMA) await d.query(s);
    expect({ ...(await snapshot(d)), sessions: await d.query("SELECT * FROM workspace_sessions ORDER BY id") }).toEqual(once);
  }, 60_000);

  it("existing cookies keep working: each workspace's browser becomes its first session", async () => {
    const d = await legacyDatabase();
    for (const s of SCHEMA) await d.query(s);
    const sessions = await d.query<{ id: string; workspace_id: string; token_hash: string; via: string }>("SELECT id, workspace_id, token_hash, via FROM workspace_sessions ORDER BY id");
    expect(sessions).toEqual([
      { id: "wss_ws_other", workspace_id: "ws_other", token_hash: sha("other-cookie"), via: "original" },
      { id: "wss_ws_prod", workspace_id: "ws_prod", token_hash: sha("prod-cookie"), via: "original" },
    ]);
    expect((await resolveToken(d, "prod-cookie"))?.id).toBe("ws_prod");
    expect((await resolveToken(d, "other-cookie"))?.id).toBe("ws_other");
    expect(await resolveToken(d, "unknown-cookie")).toBeUndefined();
  }, 60_000);

  it("rolling back is safe: the old release's queries still work on the migrated database", async () => {
    const d = await legacyDatabase();
    for (const s of SCHEMA) await d.query(s);
    // The queries 381a8c9 runs, unchanged.
    expect(await d.query("SELECT id, created_at, expires_at FROM workspaces WHERE token_hash = $1 AND expires_at > now()", [sha("prod-cookie")])).toHaveLength(1);
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_new_old_code', $1, now() + interval '30 days')", [sha("rollback-cookie")]);
    await d.query("INSERT INTO investigations (id, workspace_id, agent_id, source_ref, name, status) VALUES ('inv_2', 'ws_prod', 'ag_1', 'conv-2', 'x', 'failed')");
    await d.query("DELETE FROM workspaces WHERE expires_at < now()");
    // A workspace the old code created after the migration is picked up by the new code.
    expect((await resolveToken(d, "rollback-cookie"))?.id).toBe("ws_new_old_code");
  }, 60_000);
});

describe("migrating saved agent investigations to completion-based retention", () => {
  /** A database from a release with agent_cases but no retention (8edf5c4/35c29c8), holding cases of different ages. */
  async function preRetentionDatabase(): Promise<Db> {
    const pg = new PGlite();
    const d: Db = {
      query: async (sql, params = []) => (await pg.query(sql, params as unknown[])).rows as never,
      transaction: (fn) => pg.transaction((t) => fn({ query: async (sql, params = []) => (await t.query(sql, params as unknown[])).rows as never })),
    };
    for (const s of SCHEMA_381A8C9) await d.query(s);
    await d.query(`CREATE TABLE agent_cases (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      subject TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL, report JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await d.query("ALTER TABLE agent_cases ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0");
    await d.query("INSERT INTO workspaces (id, token_hash, expires_at) VALUES ('ws_c', 'h', now() + interval '20 days')");
    const add = (id: string, age: string) => d.query(`INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, created_at) VALUES ($1, 'ws_c', 's', 'k', 'x', '{}', now() - $2::interval)`, [id, age]);
    await add("case_3days", "72 hours");
    await add("case_49h", "49 hours");
    await add("case_47h", "47 hours");
    await add("case_1h", "1 hour");
    return d;
  }
  /** The condition every read applies (lib/discovery/cases.ts uses NOT_EXPIRED). */
  const readable = async (d: Db) => ((await d.query("SELECT id FROM agent_cases WHERE workspace_id = 'ws_c' AND expires_at > now() ORDER BY id")) as { id: string }[]).map((r) => r.id);

  it("cases already past 48 hours are unreachable as soon as the migration has run; the others keep the rest of their window", async () => {
    const d = await preRetentionDatabase();
    for (const s of SCHEMA) await d.query(s); // migrate() runs all of this before the database is handed to any request
    expect(await readable(d)).toEqual(["case_1h", "case_47h"]);
    const rows = (await d.query(
      "SELECT id, retention, completed_at = created_at AS anchored, EXTRACT(EPOCH FROM expires_at - completed_at) / 3600 AS hours FROM agent_cases ORDER BY id",
    )) as { id: string; retention: string; anchored: boolean; hours: string }[];
    expect(rows.map((r) => [r.id, r.retention, r.anchored, Number(r.hours)])).toEqual([
      ["case_1h", "free", true, 48],
      ["case_3days", "free", true, 48],
      ["case_47h", "free", true, 48],
      ["case_49h", "free", true, 48],
    ]);
  }, 60_000);

  it("is idempotent and leaves no case without a bounded expiry", async () => {
    const d = await preRetentionDatabase();
    for (const s of SCHEMA) await d.query(s);
    const once = await d.query("SELECT * FROM agent_cases ORDER BY id");
    for (const s of SCHEMA) await d.query(s);
    expect(await d.query("SELECT * FROM agent_cases ORDER BY id")).toEqual(once);
    const cols = (await d.query("SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'agent_cases' AND column_name IN ('retention', 'completed_at', 'expires_at') ORDER BY column_name")) as { column_name: string; is_nullable: string }[];
    expect(cols).toEqual([
      { column_name: "completed_at", is_nullable: "NO" },
      { column_name: "expires_at", is_nullable: "NO" },
      { column_name: "retention", is_nullable: "NO" },
    ]);
    await expect(d.query("INSERT INTO agent_cases (id, workspace_id, subject, kind, summary, report, retention, completed_at, expires_at) VALUES ('x', 'ws_c', 's', 'k', 'x', '{}', 'free', now(), now() + interval '8 days')")).rejects.toThrow(/agent_cases_retention_bounded/);
  }, 60_000);
});
