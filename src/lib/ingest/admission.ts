import "server-only";
import { db, lockFor } from "@/lib/db";
import { ingestLimits } from "./limits";
import { TERMS_VERSION } from "./terms";

/**
 * Who may use SDK ingestion.
 *
 * A workspace is admitted when ingestion is enabled on the deployment (SOLACE_INGEST_ENABLED=1), the
 * workspace is not blocked (SOLACE_INGEST_BLOCKED), and either:
 *  - it is on the operator allowlist SOLACE_INGEST_WORKSPACES (comma-separated ids, or "*"), or
 *  - it has an admission row (ingest_admissions), created by self-serve sign-up from the workspace's
 *    own browser after accepting the terms and privacy policy.
 *
 * Self-serve admission is open only when SOLACE_INGEST_ADMISSION=open. It is bounded: at most
 * `dailyAdmissions` per UTC day (a durable counter that survives workspace deletion, so deleting and
 * re-admitting does not reset it), at most `maxAdmittedWorkspaces` admitted at once, and a per-client
 * throttle in the action. Admission grants nothing beyond the existing per-workspace and global quotas,
 * storage ceilings, redaction and key scoping. An admission is deleted with its workspace.
 *
 * Emergency controls: SOLACE_INGEST_ADMISSION unset (no new self-serve admissions), SOLACE_INGEST_BLOCKED
 * (refuse named workspaces at once), SOLACE_INGEST_ENABLED unset (ingestion off for everyone).
 */
export { TERMS_VERSION } from "./terms";

const list = (name: string) => (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Ingestion is off unless SOLACE_INGEST_ENABLED=1. */
export const ingestEnabled = () => process.env.SOLACE_INGEST_ENABLED === "1";

/** Self-serve admission is open only with SOLACE_INGEST_ADMISSION=open (and ingestion enabled). */
export const selfServeOpen = () => ingestEnabled() && process.env.SOLACE_INGEST_ADMISSION === "open";

export const workspaceBlocked = (workspaceId: string) => list("SOLACE_INGEST_BLOCKED").includes(workspaceId);

/** On the operator allowlist (no database lookup). */
export function workspaceInvited(workspaceId: string): boolean {
  if (!ingestEnabled() || workspaceBlocked(workspaceId)) return false;
  const l = list("SOLACE_INGEST_WORKSPACES");
  return l.includes("*") || l.includes(workspaceId);
}

/** May this workspace create keys and ingest? */
export async function workspaceAdmitted(workspaceId: string): Promise<boolean> {
  if (!ingestEnabled() || workspaceBlocked(workspaceId)) return false;
  if (workspaceInvited(workspaceId)) return true;
  const [r] = await (await db()).query("SELECT 1 FROM ingest_admissions WHERE workspace_id = $1", [workspaceId]);
  return !!r;
}

export type AdmissionRefusal = "closed" | "blocked" | "daily-limit" | "capacity";
export class AdmissionRefused extends Error {
  constructor(public readonly reason: AdmissionRefusal) {
    super(reason);
    this.name = "AdmissionRefused";
  }
}

const utcDay = (t = new Date()) => t.toISOString().slice(0, 10);

/**
 * Admit a workspace by self-serve sign-up. Idempotent: an admitted workspace stays admitted and is not
 * counted again. The caps are checked and the admission recorded in one transaction, serialised across
 * the service, so concurrent sign-ups cannot exceed them.
 */
export async function admitWorkspace(workspaceId: string): Promise<{ admitted: true; already: boolean }> {
  if (!selfServeOpen()) throw new AdmissionRefused("closed");
  if (workspaceBlocked(workspaceId)) throw new AdmissionRefused("blocked");
  const lim = ingestLimits();
  return (await db()).transaction(async (tx) => {
    await lockFor(tx, "ingest-admissions");
    const [existing] = await tx.query("SELECT 1 FROM ingest_admissions WHERE workspace_id = $1", [workspaceId]);
    if (existing) return { admitted: true as const, already: true };
    const [today] = await tx.query<{ admissions: number }>("SELECT admissions FROM ingest_admission_usage WHERE day = $1", [utcDay()]);
    if (Number(today?.admissions ?? 0) >= lim.dailyAdmissions) throw new AdmissionRefused("daily-limit");
    const [{ n }] = await tx.query<{ n: string | number }>("SELECT count(*) AS n FROM ingest_admissions");
    if (Number(n) >= lim.maxAdmittedWorkspaces) throw new AdmissionRefused("capacity");
    await tx.query("INSERT INTO ingest_admissions (workspace_id, via, terms_version) VALUES ($1, 'self-serve', $2)", [workspaceId, TERMS_VERSION]);
    await tx.query(
      "INSERT INTO ingest_admission_usage (day, admissions) VALUES ($1, 1) ON CONFLICT (day) DO UPDATE SET admissions = ingest_admission_usage.admissions + 1",
      [utcDay()],
    );
    return { admitted: true as const, already: false };
  });
}

export async function admissionOf(workspaceId: string): Promise<{ via: string; termsVersion: string | null; admittedAt: string } | null> {
  const [r] = await (await db()).query<{ via: string; terms_version: string | null; admitted_at: string | Date }>(
    "SELECT via, terms_version, admitted_at FROM ingest_admissions WHERE workspace_id = $1",
    [workspaceId],
  );
  return r ? { via: r.via, termsVersion: r.terms_version, admittedAt: new Date(r.admitted_at).toISOString() } : null;
}
