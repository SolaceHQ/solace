/**
 * How long a saved agent investigation is kept. The single place that decides it.
 *
 * A case is deleted a fixed number of hours after its investigation COMPLETED (`agent_cases.completed_at`,
 * the moment the finished case was handed to storage). Today every workspace is on the free tier: 48 hours.
 *
 * Retention is always bounded. Every tier is an explicit entry in RETENTION_TIERS with a whole number of
 * hours no greater than MAX_CASE_RETENTION_HOURS; there is no "unlimited" value, no null and no
 * environment override. The database enforces the same bound (`agent_cases_retention_bounded`:
 * completed_at < expires_at <= completed_at + 168 hours, both NOT NULL), so neither a code change that
 * forgets the check nor a direct UPDATE can store an unbounded or missing expiry.
 *
 * For a future credits or wallet system: grant a tier in `caseRetentionFor` (new cases), or extend an
 * existing case with `retentionWindow` and an UPDATE of `retention` and `expires_at` (recomputed from
 * `completed_at`). Reads, storage limits and deletion all follow `expires_at` and need no change.
 */
export const RETENTION_TIERS = {
  /** Every workspace today. */
  free: 48,
  /** Defined for a future paid extension; not granted anywhere yet. */
  "extended-3d": 72,
  /** Defined for a future paid extension; not granted anywhere yet. */
  "extended-7d": 168,
} as const satisfies Record<string, number>;

export type RetentionTier = keyof typeof RETENTION_TIERS;

/** The longest retention any tier may have, in hours (7 days). Mirrored by the database constraint. */
export const MAX_CASE_RETENTION_HOURS = 168;

export const FREE_CASE_RETENTION_HOURS = RETENTION_TIERS.free;

/** A tier's window in hours, checked: a whole number from 1 to MAX_CASE_RETENTION_HOURS. Throws otherwise. */
export function retentionWindow(tier: RetentionTier): { tier: RetentionTier; hours: number } {
  const hours: number | undefined = (RETENTION_TIERS as Record<string, number>)[tier];
  if (hours === undefined || !Number.isInteger(hours) || hours < 1 || hours > MAX_CASE_RETENTION_HOURS) throw new Error(`Invalid retention tier: ${String(tier)}`);
  return { tier, hours };
}

/** The retention a new case in this workspace gets. Async so a future tier can be looked up. */
export async function caseRetentionFor(workspaceId: string): Promise<{ tier: RetentionTier; hours: number }> {
  void workspaceId;
  return retentionWindow("free");
}

/** SQL condition for a case that is still visible and counted ("a" is the agent_cases alias or table). */
export const NOT_EXPIRED = (a = "agent_cases") => `${a}.expires_at > now()`;
