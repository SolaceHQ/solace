import "server-only";
import { db, DatabaseNotConfigured } from "@/lib/db";
import { ingestLimits } from "./limits";
import { logError } from "@/lib/server/logError";

/**
 * Retention housekeeping. Deletes, in bounded batches:
 *  - expired workspaces (cascading to their sessions, agents, keys, runs, events, investigations);
 *  - raw SDK events and run records older than `retentionDays` (by receipt);
 *  - SDK investigation reports older than `reportRetentionDays` (by first build), with their run's
 *    remaining raw data, so a deleted report can never be rebuilt;
 *  - daily usage rows older than 90 days, and used or expired transfer links;
 *  - saved agent investigations whose retention has ended (`agent_cases.expires_at`, see
 *    lib/discovery/caseRetention.ts), with their activity entries (ON DELETE CASCADE).
 *
 * It does not depend on ingest traffic: it runs after workspace page loads (`maybeRunHousekeeping`,
 * scheduled with `after()` so it never delays a response), after ingest requests (deferred the same
 * way, see `defer()` in src/lib/server/defer.ts), when a workspace is created, and once a day from a
 * Vercel Cron Job (`/api/cron/housekeeping`, so it also runs when Solace receives no traffic);
 * opportunistic runs happen at most once per 10 minutes per server instance, repeating batches until
 * done or a time budget is spent. Reads also filter expired SDK reports, so a report past retention is
 * never shown even if its deletion is still pending; the same holds for expired agent investigations.
 * What is due is decided from the database (timestamps), never from in-memory timers, so a restart or
 * a new instance loses nothing: the next run deletes whatever is due.
 */
const g = globalThis as unknown as { __solaceHousekeeping?: { at: number; running: Promise<HousekeepingResult> | null } };
const state = () => (g.__solaceHousekeeping ??= { at: 0, running: null });

export interface HousekeepingResult {
  workspaces: number;
  events: number;
  runs: number;
  reports: number;
  cases: number;
}

const BATCH = 2_000;
const BUDGET_MS = 5_000;

export async function runHousekeeping(now = new Date(), opts: { budgetMs?: number } = {}): Promise<HousekeepingResult> {
  const d = await db();
  const lim = ingestLimits();
  const deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS);
  const out: HousekeepingResult = { workspaces: 0, events: 0, runs: 0, reports: 0, cases: 0 };
  const rawCutoff = new Date(now.getTime() - lim.retentionDays * 86_400_000).toISOString();
  const reportCutoff = new Date(now.getTime() - lim.reportRetentionDays * 86_400_000).toISOString();

  /**
   * Repeat a bounded DELETE until one deletes nothing or the budget runs out. A short batch is not
   * proof of the end: concurrent deletions (another instance, or a case save's own sweep) can take rows
   * from under a batch, so only an empty batch means nothing is left.
   */
  const drain = async (sql: string, params: unknown[]) => {
    let total = 0;
    for (;;) {
      const rows = await d.query(sql, params);
      total += rows.length;
      if (rows.length === 0 || Date.now() > deadline) return total;
    }
  };

  out.workspaces = await drain(`DELETE FROM workspaces WHERE id IN (SELECT id FROM workspaces WHERE expires_at < $1 LIMIT ${BATCH}) RETURNING id`, [now.toISOString()]);

  // SDK reports past their maximum age, then whatever raw data their runs still have.
  for (;;) {
    const gone = await d.query<{ workspace_id: string; source_ref: string }>(
      `DELETE FROM investigations WHERE id IN (SELECT id FROM investigations WHERE source = 'sdk' AND created_at < $1 LIMIT ${BATCH}) RETURNING workspace_id, source_ref`,
      [reportCutoff],
    );
    out.reports += gone.length;
    if (gone.length) {
      const ws = gone.map((r) => r.workspace_id), runs = gone.map((r) => r.source_ref);
      const pairs = "SELECT * FROM unnest($1::text[], $2::text[]) AS t(workspace_id, run_id)";
      out.events += (await d.query(`DELETE FROM ingest_events e USING (${pairs}) p WHERE e.workspace_id = p.workspace_id AND e.run_id = p.run_id RETURNING 1`, [ws, runs])).length;
      out.runs += (await d.query(`DELETE FROM ingest_runs r USING (${pairs}) p WHERE r.workspace_id = p.workspace_id AND r.run_id = p.run_id RETURNING 1`, [ws, runs])).length;
    }
    if (gone.length < BATCH || Date.now() > deadline) break;
  }

  out.events += await drain(`DELETE FROM ingest_events WHERE ctid IN (SELECT ctid FROM ingest_events WHERE received_at < $1 LIMIT ${BATCH}) RETURNING 1`, [rawCutoff]);
  out.runs += await drain(`DELETE FROM ingest_runs WHERE ctid IN (SELECT ctid FROM ingest_runs WHERE last_received_at < $1 LIMIT ${BATCH}) RETURNING 1`, [rawCutoff]);
  // Agent investigations past their retention; their activity entries go with them (ON DELETE CASCADE).
  // A backlog larger than the time budget allows is not lost: what is due is read from expires_at, so
  // the next run (scheduled daily, see app/api/cron/housekeeping, or after any request) continues it.
  out.cases = await drain(`DELETE FROM agent_cases WHERE id IN (SELECT id FROM agent_cases WHERE expires_at <= $1 LIMIT ${BATCH}) RETURNING 1`, [now.toISOString()]);
  // Activity entries of cases recorded before entries were linked to their case (free tier, 48 hours).
  await d.query("DELETE FROM activity WHERE kind = 'case-created' AND case_id IS NULL AND at < $1::timestamptz - interval '48 hours'", [now.toISOString()]);
  await d.query("DELETE FROM ingest_usage WHERE day < ($1::timestamptz - interval '90 days')::date", [now.toISOString()]);
  await d.query("DELETE FROM workspace_transfers WHERE (expires_at IS NOT NULL AND expires_at < $1) OR (used_at IS NOT NULL AND used_at < $1::timestamptz - interval '1 day')", [now.toISOString()]);
  return out;
}

/** Run housekeeping if this instance has not in the last 10 minutes. Never throws. */
export async function maybeRunHousekeeping(): Promise<HousekeepingResult | null> {
  const s = state();
  if (s.running || Date.now() - s.at < 600_000) return null;
  s.at = Date.now();
  s.running = runHousekeeping();
  try {
    return await s.running;
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return null;
    logError("[housekeeping] failed", e);
    s.at = 0; // retry on the next opportunity
    return null;
  } finally {
    s.running = null;
  }
}

export function resetHousekeepingForTests() {
  g.__solaceHousekeeping = undefined;
}
