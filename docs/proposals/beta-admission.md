# Proposal: database-backed admission to the SDK beta

**Status (2026-12-05): superseded. Database-backed, self-serve admission is implemented
(`src/lib/ingest/admission.ts`, see [docs/ingestion.md](../ingestion.md#admission)) and enabled in
production on the owner's instruction.**

## The problem today

A workspace may create keys and send events only if its ID is listed in the `SOLACE_INGEST_WORKSPACES`
environment variable (`workspaceInvited()` in `src/lib/ingest/keys.ts`). On Vercel a changed variable
reaches only new deployments, so admitting one developer means:

1. the developer sends a workspace ID by some unnamed channel;
2. the owner edits a production environment variable;
3. the owner redeploys production.

The same steps are needed to remove someone. This doesn't scale past a handful of people, puts an
infrastructure change and a deployment in every admission, and gives no record of who was admitted
when.

## Recommendation

Keep the beta invite-only, but move the decision into the database, and admit people with
**single-use invite codes** that the owner creates from the command line.

This keeps the owner's decision that Solace has **no accounts**: there is no admin UI and no login.
Creating codes needs database credentials, which only the owner has.

### Flow

1. The owner runs `npm run beta:invite -- --note "Ada, agent team" --days 14`. It prints a code
   (`solace_inv_…`) **once**. Only its SHA-256 hash is stored.
2. The owner sends the code to the developer.
3. The developer opens the SDK page, clicks **Start a workspace** if needed, and enters the code in a
   new **Join the beta** form.
4. The code is consumed in one transaction, the workspace is admitted, and the workspace's Activity
   log records the admission. The page shows **Ingestion keys** at once, with no deployment.

The owner can also admit a known workspace ID directly (`npm run beta:admit -- ws_…`), list
admissions (`npm run beta:list`) and revoke one (`npm run beta:revoke -- ws_…`).

### Schema (additive, idempotent, like every existing migration)

```sql
CREATE TABLE IF NOT EXISTS ingest_admissions (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  admitted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  via          TEXT NOT NULL,          -- 'invite' | 'owner'
  invite_id    TEXT,
  note         TEXT,
  revoked_at   TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS ingest_invites (
  id         TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL UNIQUE,     -- SHA-256 of the code; the code itself is never stored
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  max_uses   INTEGER NOT NULL DEFAULT 1,
  uses       INTEGER NOT NULL DEFAULT 0,
  revoked_at TIMESTAMPTZ
);
```

A deleted workspace takes its admission with it (`ON DELETE CASCADE`). An invite is never tied to a
person, only to a note the owner writes.

### Code changes

| Where | Change |
| --- | --- |
| `src/lib/db/schema.ts` | The two tables above. `src/lib/db/migration.test.ts` keeps proving the migration is additive. |
| `src/lib/ingest/keys.ts` | `workspaceInvited()` becomes async: admitted if a non-revoked `ingest_admissions` row exists. `SOLACE_INGEST_WORKSPACES` stays as an override (`*` for tests and local development; explicit IDs during the transition). `SOLACE_INGEST_ENABLED` stays the master switch. |
| `src/lib/ingest/service.ts` | The admission check joins the key lookup that already runs on every request, so it adds no query. |
| `src/lib/ingest/actions.ts` | `redeemInviteAction`: rate-limited with the existing per-client limiter, one atomic `UPDATE … WHERE uses < max_uses AND expires_at > now() AND revoked_at IS NULL`, then the admission insert, in one transaction. The same generic error for unknown, expired, used and revoked codes. |
| `src/app/app/sdk/page.tsx` | A **Join the beta** form for workspaces that are not admitted, beside the workspace ID. |
| `scripts/beta-*.ts` | Owner CLI (invite, admit, list, revoke), run with `DATABASE_URL`. |
| Tests | Unit: redemption races (two browsers, one code), expiry, revocation cutting off ingestion at once, the env override. E2E: redeem a code, create a key, send a run. |

### Safety properties

- **Revocation is immediate.** Ingestion checks admission on every request, so a revoked workspace's
  keys get `INGEST_NOT_ENABLED` on their next request, with no deployment.
- **Capacity stays bounded.** The current limits are sized for 3 to 5 workspaces. Add
  `SOLACE_INGEST_MAX_ADMITTED` (default 5): redemption fails cleanly once it is reached, so a leaked
  code cannot grow the beta past what the free plans carry.
- **Codes are secrets.** They are hashed at rest, shown once, expire (default 14 days), are
  single-use by default, and redemption is rate-limited.
- **Auditable.** Each admission records how it happened (invite or owner) and when. The workspace's
  Activity log shows it to the workspace too.

## Decisions for the owner

1. Invite codes (recommended), or keep ID requests and use only `beta:admit`?
2. The maximum number of admitted workspaces (proposed: 5, matching the current limits).
3. The **contact channel** developers use to ask for an invite: an email address or a form. The
   tutorial and the SDK page need it, and this proposal cannot pick one.

Estimated effort: about one focused day, including tests. It changes production code, so it follows
the normal review, `npm run check` and approval path. Deploying it is a separate approval.
