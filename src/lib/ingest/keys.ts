import "server-only";
import { db, lockFor } from "@/lib/db";
import { newId, randomToken, sha256 } from "@/lib/security/crypto";
import { ingestLimits } from "./limits";

/**
 * Write-only ingestion keys.
 *
 *  - A key is `solace_ik_` + 43 base64url characters (256 random bits). Only its SHA-256 is stored, so a
 *    database leak yields no usable key; the full key is shown once, when it is created.
 *  - A key authenticates exactly one thing: adding events to its own workspace (POST /api/v1/ingest).
 *    No page or API accepts it for reading, and the ingest response contains only counts and per-event
 *    rejection codes for the events in that request.
 *  - Keys are managed only from the workspace (its browser cookie). Revocation takes effect on the next
 *    request; rotation creates a new key and revokes the old one in one step.
 *  - Keys die with their workspace (ON DELETE CASCADE) and stop working as soon as it expires.
 */
export const KEY_PREFIX = "solace_ik_";
export const KEY_PATTERN = /^solace_ik_[A-Za-z0-9_-]{43}$/;

export interface IngestKey {
  id: string;
  label: string;
  /** First characters of the key, for recognising it. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  acceptedEvents: number;
  duplicateEvents: number;
  rejectedEvents: number;
  /** Code and time of the most recent rejected event or request, e.g. "RUN_CLOSED at 2026-…". */
  lastRejection: string | null;
  /** The sending SDK's last self-reported delivery health. */
  lastDelivery: { sdk: string; processId: string | null; sentEvents: number | null; dropped: Record<string, number>; at: string } | null;
}

type Row = {
  id: string;
  label: string;
  prefix: string;
  created_at: string | Date;
  last_used_at: string | Date | null;
  revoked_at: string | Date | null;
  accepted_events: string | number;
  duplicate_events: string | number;
  rejected_events: string | number;
  last_rejection: string | null;
  last_delivery: IngestKey["lastDelivery"] | string | null;
};
const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
const toKey = (r: Row): IngestKey => ({
  id: r.id,
  label: r.label,
  prefix: r.prefix,
  createdAt: iso(r.created_at)!,
  lastUsedAt: iso(r.last_used_at),
  revokedAt: iso(r.revoked_at),
  acceptedEvents: Number(r.accepted_events),
  duplicateEvents: Number(r.duplicate_events),
  rejectedEvents: Number(r.rejected_events),
  lastRejection: r.last_rejection,
  lastDelivery: typeof r.last_delivery === "string" ? JSON.parse(r.last_delivery) : r.last_delivery,
});

export class KeyLimitReached extends Error {}

export async function listKeys(workspaceId: string): Promise<IngestKey[]> {
  return (await (await db()).query<Row>("SELECT * FROM ingest_keys WHERE workspace_id = $1 ORDER BY revoked_at IS NOT NULL, created_at DESC", [workspaceId])).map(toKey);
}

/**
 * Create a key. Returns the full key once; it cannot be retrieved again.
 *
 * The active-key limit is checked and the key inserted in one transaction, serialised per workspace,
 * so concurrent creations cannot all pass the check and exceed the limit.
 */
export async function createKey(workspaceId: string, label: string): Promise<{ key: IngestKey; secret: string }> {
  const max = ingestLimits().maxActiveKeys;
  const secret = `${KEY_PREFIX}${randomToken(32)}`;
  const r = await (await db()).transaction(async (tx) => {
    await lockFor(tx, `ingest-keys:${workspaceId}`);
    const [{ n }] = await tx.query<{ n: string | number }>("SELECT count(*) AS n FROM ingest_keys WHERE workspace_id = $1 AND revoked_at IS NULL", [workspaceId]);
    if (Number(n) >= max) throw new KeyLimitReached(`A workspace can have at most ${max} active ingestion keys. Revoke one first.`);
    const [row] = await tx.query<Row>("INSERT INTO ingest_keys (id, workspace_id, label, token_hash, prefix) VALUES ($1, $2, $3, $4, $5) RETURNING *", [
      newId("ik"),
      workspaceId,
      label,
      sha256(secret),
      secret.slice(0, KEY_PREFIX.length + 6),
    ]);
    return row;
  });
  return { key: toKey(r), secret };
}

/** Revoke a key of this workspace. Idempotent; returns false when no such active key exists. */
export async function revokeKey(workspaceId: string, keyId: string): Promise<IngestKey | null> {
  const [r] = await (await db()).query<Row>("UPDATE ingest_keys SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL RETURNING *", [keyId, workspaceId]);
  return r ? toKey(r) : null;
}

/** Replace a key: a new key with the same label, and the old one revoked. */
export async function rotateKey(workspaceId: string, keyId: string): Promise<{ key: IngestKey; secret: string; revoked: IngestKey } | null> {
  // One statement, so it is atomic: either the old key is revoked and the new one exists, or nothing
  // changed. Two concurrent rotations of the same key cannot both succeed (the UPDATE matches once).
  const secret = `${KEY_PREFIX}${randomToken(32)}`;
  const [r] = await (await db()).query<{ revoked: Row | string | null; created: Row | string | null }>(
    `WITH old AS (
       UPDATE ingest_keys SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL RETURNING *
     ), created AS (
       INSERT INTO ingest_keys (id, workspace_id, label, token_hash, prefix) SELECT $3, workspace_id, label, $4, $5 FROM old RETURNING *
     )
     SELECT (SELECT row_to_json(old) FROM old) AS revoked, (SELECT row_to_json(created) FROM created) AS created`,
    [keyId, workspaceId, newId("ik"), sha256(secret), secret.slice(0, KEY_PREFIX.length + 6)],
  );
  const row = (v: Row | string | null) => (typeof v === "string" ? (JSON.parse(v) as Row) : v);
  const revoked = row(r?.revoked ?? null);
  const created = row(r?.created ?? null);
  if (!revoked || !created) return null;
  return { key: toKey(created), secret, revoked: toKey(revoked) };
}

export interface KeyPrincipal {
  keyId: string;
  workspaceId: string;
}

/**
 * The workspace a presented key may write to, or null. The key must have the expected format, match a
 * stored hash, be unrevoked, and belong to a workspace that has not expired. Constant-time comparison
 * is not needed: the lookup is by hash of a 256-bit secret.
 */
export async function authenticateKey(presented: string | null): Promise<KeyPrincipal | null> {
  if (!presented || !KEY_PATTERN.test(presented)) return null;
  const [r] = await (await db()).query<{ id: string; workspace_id: string }>(
    "SELECT k.id, k.workspace_id FROM ingest_keys k JOIN workspaces w ON w.id = k.workspace_id WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND w.expires_at > now()",
    [sha256(presented)],
  );
  return r ? { keyId: r.id, workspaceId: r.workspace_id } : null;
}

/** Ingestion is off unless SOLACE_INGEST_ENABLED=1 (it is not set in production). */
export const ingestEnabled = () => process.env.SOLACE_INGEST_ENABLED === "1";

/**
 * Invite-only beta: workspaces allowed to create keys and ingest, from SOLACE_INGEST_WORKSPACES
 * (comma-separated workspace ids, or "*" for every workspace). Empty means none.
 */
export function workspaceInvited(workspaceId: string): boolean {
  if (!ingestEnabled()) return false;
  const list = (process.env.SOLACE_INGEST_WORKSPACES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(workspaceId);
}
