/**
 * How long a saved agent investigation is kept. The single place that decides it.
 *
 * Today every workspace is on the free tier: a case is deleted 48 hours after it is created. Each case
 * stores its own `retention` (the tier that applied) and `expires_at` (NULL = kept until deleted), so a
 * future credits or wallet system can give a workspace a longer or permanent tier here, or extend one
 * existing case by updating those two columns, without changing how cases are read, counted or deleted:
 * reads hide a case once `expires_at` has passed, storage limits count only cases that have not
 * expired, and housekeeping (lib/ingest/retention.ts) deletes expired ones.
 */
export const FREE_CASE_RETENTION_HOURS = 48;

export interface CaseRetention {
  /** Recorded with the case. */
  tier: "free";
  /** Hours from creation until deletion; null would mean kept until deleted (no tier offers it yet). */
  hours: number | null;
}

/** The retention a new case in this workspace gets. Async so a future tier can be looked up. */
export async function caseRetentionFor(workspaceId: string): Promise<CaseRetention> {
  void workspaceId;
  return { tier: "free", hours: FREE_CASE_RETENTION_HOURS };
}

/** SQL condition for a case that is still visible and counted ("a" is the agent_cases alias or table). */
export const NOT_EXPIRED = (a = "agent_cases") => `(${a}.expires_at IS NULL OR ${a}.expires_at > now())`;
