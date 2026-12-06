# Deployment

Deploying needs the project owner's explicit approval (see `CLAUDE.md`). This page records the
configuration; the release procedure is in [release.md](release.md).

## Current state (verified 2026-12-05)

Checked read-only through the Vercel API and with a request to Production; nothing was changed.

- Vercel project **solace-new** (team `oxgideon`, Hobby plan, region `iad1`). The old `solace` project
  is separate and is not to be touched.
- Deployments are made with the Vercel CLI; each records its commit as metadata. No Git integration
  builds automatically: the branch pushes of 2026-12-04 and 2026-12-05 created no deployments.
  Confirm in the dashboard (Settings, **Git**) before the first merge into the default branch, and
  connect Git only as described in [release.md](release.md).
- **Production (`https://www.solace.fast`, `https://solace.fast`) serves commit `fbd71e2`**, deployment
  `dpl_B1eqHgzoMoqqdMq5Q5JdGhvPYyLi`, created 2026-12-05 22:02 UTC: SDK ingestion **on**, with
  self-serve admission (public beta), privacy policy and terms. Verified on production that day: sign-up
  with terms acceptance, key creation, the tutorial agent (24 of 24 events delivered), the investigation,
  isolation from another browser, deletion, and `401` for missing, invalid and deleted keys.
- Rollback targets: `dae1952` (`dpl_HNUdH8QMvgHoSyhZtqRApCALeWY3`, ingestion on, allowlist only, nobody
  admitted) and `9997e1f` (`dpl_EaWsGb8rBdgoYQB1VqVu4eXHXyT5`). A rollback leaves the new tables in place;
  older code ignores them.
- Production environment variables (names checked, secret values not read): `DATABASE_URL` and
  `SOLACE_SECRET_KEY` (sensitive, unchanged), `SOLACE_INGEST_ENABLED=1`, `SOLACE_INGEST_ADMISSION=open`,
  and `SOLACE_INGEST_WORKSPACES=none` (encrypted). No explicit `SOLACE_CLIENT_IP_HEADER` (on Vercel the
  code uses `x-vercel-forwarded-for` when it is unset). Preview has `SOLACE_INGEST_ENABLED=0` and
  `SOLACE_INGEST_WORKSPACES=none`.

### Production deployment history

| Created (UTC) | Commit | Deployment | Notes |
| --- | --- | --- | --- |
| 2026-12-05 22:02 | `fbd71e2` | `dpl_B1eqHgzoMoqqdMq5Q5JdGhvPYyLi` | **Current.** Self-serve SDK admission (public beta), SDK discovery, privacy policy and terms. |
| 2026-12-05 21:32 | `dae1952` | `dpl_HNUdH8QMvgHoSyhZtqRApCALeWY3` | Ingestion enabled, allowlist `none` after the release tests. Rollback candidate. |
| 2026-12-05 21:20 | `dae1952` | `dpl_HJ5SEBgqmFiEdfm1eiUGom8pK8Ek` | Two test workspaces admitted for the end-to-end release test (since removed). |
| 2026-12-05 21:15 | `dae1952` | `dpl_HAMNt7CVdCrCFbgjDwdcreNqCcfR` | Ingestion enabled, nobody admitted. |
| 2026-12-04 15:53 | `9997e1f` | `dpl_EaWsGb8rBdgoYQB1VqVu4eXHXyT5` | SDK ingestion hardening, beta limits, recovery and transfer; ingestion off. |
| 2026-12-04 10:33 | `5024d26` | `dpl_FUqU39FRQaWbUXC4yRYRoWZLk7kU` | Homepage contract address and footer links, built on `381a8c9`. Rollback candidate. |
| 2026-12-03 10:17 | `381a8c9` (inferred) | `dpl_Bv8ySzweBq7gfKNWc6kRWK8C32b1` | No commit metadata in Vercel; `5024d26` records that it was built on the production commit `381a8c9`. |
| 2026-12-02 23:37 | not recorded | `dpl_8pjnbhN2RkbFxjwqFZp9AcmbGV3D` | No commit metadata. |
| 2026-12-01 00:31 | not recorded | `dpl_2heEJrMQrqKnQEssWUfaBmosSmkc` | First deployment of the project; no commit metadata. |

A later non-production deployment of `9997e1f` (`dpl_GtNKMRYJoDLZW9owupmABCHE1gJD`, 2026-12-04
21:22 UTC, no target) is not serving Production.

### What the next deployment changes

The release branch (agent investigations, prepared for release, not deployed) adds, relative to the
deployed `fbd71e2`: identifier and uploaded-record investigations (`/app/investigate`), the
`agent_cases` table and its storage limits. Deploying it needs the owner's approval.

- **Schema (additive, applied at cold start, before the database serves any request):**
  `CREATE TABLE IF NOT EXISTS agent_cases`; `ADD COLUMN IF NOT EXISTS` `bytes`, `retention`,
  `completed_at`, `expires_at`; backfills for cases saved before retention existed (`completed_at =
  created_at`, the time they were stored when their investigation completed; `expires_at =
  completed_at + 48 hours`, so any already older than 48 hours are unreachable at once); then
  `retention`, `completed_at`, `expires_at` become NOT NULL and the constraint
  `agent_cases_retention_bounded` (at most 168 hours) is added; indexes `agent_cases_workspace`,
  `agent_cases_expiry`; and `activity.case_id ... REFERENCES agent_cases(id) ON DELETE CASCADE`.
  Production (`fbd71e2`) has no `agent_cases` table, so there the backfills have nothing to do. Older
  code ignores the new table and columns, so a rollback to `fbd71e2`
  (`dpl_B1eqHgzoMoqqdMq5Q5JdGhvPYyLi`) needs no database change; expired cases would then not be
  deleted until this release is back, and `fbd71e2` has no page that shows them.
- **Retention:** saved agent investigations are kept 48 hours after they complete (free tier).
- **New: `vercel.json` with one Cron Job** (`/api/cron/housekeeping`, daily at 04:17 UTC; free on
  Hobby, which allows daily jobs only; runs on production deployments only). Recommended, not required:
  a `CRON_SECRET` variable (Production, Sensitive, a random string of 16+ characters), so the daily job
  drains any backlog fully. Without it the job still runs one throttled housekeeping pass a day.
- Limits and their behaviour: [agent-investigations.md](agent-investigations.md#safety-and-limits).

## What the `9997e1f` deployment changed (relative to `381a8c9`; deployed 2026-12-04)

**No environment variable needed to be added, changed or removed.** Every new setting has a safe
default, and ingestion stays off without `SOLACE_INGEST_ENABLED`.

**Schema (applied automatically at startup).** The changes are additive, idempotent, and tested
against the 381a8c9 schema (`src/lib/db/migration.test.ts`):

- new tables `ingest_keys`, `ingest_runs`, `ingest_events`, `ingest_usage`, `ingest_global_usage`,
  `workspace_sessions`, `workspace_transfers`;
- a nullable `investigations.source` column;
- a partial index on SDK investigations;
- a backfill that gives every existing workspace's browser its first session, using the same cookie
  hash, so existing cookies keep working.

No existing column, constraint or row is changed.

The first cold starts of a new deployment run it. If two start at once, one request can fail with
a duplicate-type error from `CREATE TABLE IF NOT EXISTS`; the next request retries and succeeds.

**Behaviour changes for existing users (with the flag unset):**

1. **Sliding expiry.** Workspaces expire 30 days after any of their browsers last opened them, not 30
   days after the last write. Ingestion never extends a workspace.
2. **Recovery and transfer.**
   - Settings gains **Browsers and recovery**: attached browsers, transfer links, recovery codes,
     revoke.
   - There is a new page, `/app/recover`.
   - Turnstile protects it if Turnstile is configured.
3. **Housekeeping.** It runs after workspace page loads (at most every 10 minutes per instance, after
   the response is sent). It deletes expired workspaces and data past retention.
4. **Ingestion stays off.**
   - `/api/v1/ingest` answers `404 INGEST_DISABLED` before any other work.
   - The SDK nav link is hidden, and `/app/sdk` shows only "Not enabled on this deployment".
   - Every SDK server action does nothing.
   - This is tested against a server configured like production (`e2e/flag-off.spec.ts`,
     `src/lib/ingest/actions.test.ts`).

**SDK release candidate (Python SDK 0.1.0rc1).** Only reachable with ingestion enabled, so invisible
with the flag unset:

- rotating a key shows the new key once, above the key list (it used to vanish), and rotation is a
  single atomic statement;
- SDK investigations show the agent name the run reported ("research-bot (Python SDK)");
- reports and the SDK page say captured text is redacted twice (SDK, then server), that both passes are
  pattern-based, and that the result is not a guarantee or independently verified;
- the contract accepts the SDK's new `disabled` drop reason (additive).

**Rollback to 381a8c9 is safe.**

- The old release ignores the new tables and column, and its queries run unchanged on the migrated
  database (tested).
- After a rollback, browsers attached with a link or code (not the first browser) lose access, because
  the old release only knows the first browser's cookie.
- A first browser that was revoked stays revoked: its hash is retired.

**Ingestion was enabled in production on 2026-12-05** with the owner's explicit approval, and opened to
self-serve sign-up the same day. Still open: confirm Neon's plan limits, decide whether the Hobby
plan's non-commercial terms fit, and review the provisional limits before raising any of them.

## Production environment variables

Set these in the Vercel dashboard (solace-new, then **Settings**, then **Environment Variables**),
scoped to **Production** only, **before** the production build: variables are read at build and
runtime, and `NEXT_PUBLIC_*` values are inlined into the browser bundle at build time. Use the
**Sensitive** type for secrets so their values cannot be read back.

| Variable | Production | Value | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Required** | Pooled connection string of the production Neon database (see below) | Without it the workspace refuses to open a database on Vercel (`DatabaseNotConfigured`). Sensitive. |
| `SOLACE_SECRET_KEY` | **Required** | A new random string (see below), never the preview value | Without it storing an agent key fails in production. Sensitive. |
| `SOLACE_CLIENT_IP_HEADER` | Recommended | `x-vercel-forwarded-for` | Used automatically on Vercel when unset; setting it explicitly does not depend on system variables being exposed. |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional | Cloudflare Turnstile keys | Both or neither. The secret is Sensitive. |
| `NEXT_PUBLIC_SOLACE_X_URL` | Optional | `https://x.com/...` | Leave unset until the account exists (the button stays hidden). |
| `SOLACE_RPC_*`, `SOLACE_ALCHEMY_*`, rate and cache limits | Optional | see `.env.example` | Defaults are the public Robinhood RPCs. A paid provider needs the owner's approval. |

### Controlled beta configuration (prepared, not applied)

Approved by the owner on 2026-12-04 as the beta's initial limits. The code defaults already equal these
values (`src/lib/ingest/limits.ts`), so no limit variable is needed; setting them explicitly only pins
them against a future change of defaults. Nothing here has been applied to Vercel.

Step A, with the hardened build (ingestion stays **off**):

| Variable | Value | Environments |
| --- | --- | --- |
| `SOLACE_CLIENT_IP_HEADER` | `x-vercel-forwarded-for` | Production, Preview |

Step B (applied 2026-12-05 on the owner's approval; variables apply to new deployments, so redeploy
after any change):

| Variable | Value | Environments |
| --- | --- | --- |
| `SOLACE_INGEST_ENABLED` | `1` | Production |
| `SOLACE_INGEST_ADMISSION` | `open`: self-serve sign-up from the SDK page, within the admission caps in [ingestion.md](ingestion.md#admission) | Production |
| `SOLACE_INGEST_WORKSPACES` | `none` (operator allowlist; add `ws_...` ids to admit without sign-up); never `*` | Production |
| `SOLACE_INGEST_BLOCKED` | Optional: workspace ids to refuse at once | Production |
| `SOLACE_INGEST_DAILY_ADMISSIONS`, `SOLACE_INGEST_MAX_WORKSPACES`, `SOLACE_INGEST_GLOBAL_BYTES` | `25`, `100`, `25000000` (optional, equal the defaults) | Production |
| `SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS` | `30000` (optional, equals the default) | Production |
| `SOLACE_INGEST_GLOBAL_EVENTS` | `25000` (optional, equals the default) | Production |
| `SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS` | `500` (optional, equals the default) | Production |
| `SOLACE_INGEST_MAX_KEYS` | `3` (optional, equals the default) | Production |

To stop new sign-ups: remove `SOLACE_INGEST_ADMISSION` and redeploy (admitted workspaces keep working).
To refuse one workspace: add it to `SOLACE_INGEST_BLOCKED` and redeploy. To turn ingestion off for
everyone: remove `SOLACE_INGEST_ENABLED` and redeploy.

Never set in Production: `SOLACE_ALLOW_LOCAL_AGENT_URL`, `SOLACE_DB`, `SOLACE_DB_DIR`,
`SOLACE_RPC_RETRY_BASE_MS` (tests and local development only), `NODE_ENV` (Vercel sets it).

Not needed in Production: the extra variables the Neon integration added to Preview
(`DATABASE_URL_UNPOOLED`, `POSTGRES_*`, `PG*`, `NEON_PROJECT_ID`, `NEON_AUTH_BASE_URL`,
`VITE_NEON_AUTH_URL`). Solace reads only `DATABASE_URL`. `VERCEL_PREVIEW_FEEDBACK_ENABLED` stays
Preview only.

### Production database (Neon)

Production uses its own database. The preview database and its variables stay as they are.

1. In Neon, create a separate database for production, preferably a **new Neon project** (for
   example `solace-production`) on the free plan. A new project has its own credentials and starts
   empty. A branch of the preview project would also work, but a normal branch starts as a copy of
   its parent's data, so preview workspaces would be copied into production.
2. Region: AWS US East 1 (N. Virginia), next to the Vercel functions (`iad1`).
3. Copy the **pooled** connection string (host contains `-pooler`). Pooling suits serverless
   functions; Solace keeps at most 5 connections per function instance.
4. Use `sslmode=verify-full` in the string, for example
   `postgresql://USER:PASSWORD@HOST-pooler.REGION.aws.neon.tech/DBNAME?sslmode=verify-full`.
   Solace's driver (`pg` 8.23) already treats `sslmode=require` as `verify-full` but logs a
   deprecation warning for it; `verify-full` states the actual behaviour (certificate and host
   name checked; Neon's certificates are publicly trusted). A `channel_binding` parameter in
   Neon's string is ignored by `pg` and can be left out.
5. Do not create tables by hand. Solace creates its tables idempotently on first use
   (`src/lib/db/schema.ts`). Workspaces unused for 30 days are deleted with their data.
6. If the Neon integration is installed on the Vercel project, check that it is not set to manage
   **Production** variables, so it cannot replace `DATABASE_URL` with the preview database.

### `SOLACE_SECRET_KEY` format

`src/lib/security/crypto.ts` trims the value and derives the AES-256-GCM key as its SHA-256, so
any non-empty string is accepted and there is no required length or prefix. Its strength is the
string's randomness, so use at least 32 random bytes, for example 48 bytes in base64 (64 characters):

```
openssl rand -base64 48
```

- Generate it on your own machine and paste it straight into the Vercel dashboard. Do not put it in
  chat, the repository or `.env.example`.
- Use a different value from Preview.
- Keep it stable. There is no key rotation: stored agent keys can only be decrypted with the key
  they were encrypted with, so changing it breaks every stored agent connection.

## Vercel: client identity for rate limiting

Solace rate-limits per client. It identifies a client only by the header named in the
server-side variable `SOLACE_CLIENT_IP_HEADER`. Nothing in a request can choose the header.
Without it, every visitor shares one bucket (2 tokens/s), and a handful of people with the
Overview open would rate-limit each other.

On Vercel, use:

```
SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for
```

Why this header: Vercel's request-header documentation
(https://vercel.com/docs/headers/request-headers, last updated 2025-12-13) describes
`x-vercel-forwarded-for` as identical to `x-forwarded-for`, which Vercel overwrites ("do not
forward external IPs", to prevent IP spoofing). It also notes that `x-forwarded-for` could be
overwritten by a proxy placed on top of Vercel, while `x-vercel-forwarded-for` is not.

Automatic default on Vercel: when `SOLACE_CLIENT_IP_HEADER` is not set and Solace runs on Vercel,
it uses `x-vercel-forwarded-for` anyway. Vercel sets the `VERCEL=1` system variable at build and
runtime (https://vercel.com/docs/environment-variables/system-environment-variables, last updated
2026-07-15). That variable is tied to the project's "Enable access to System Environment Variables"
setting. If that setting is off, `VERCEL` may be absent and Solace falls back to the shared bucket,
so setting the variable explicitly (below) is still the reliable choice. `SOLACE_CLIENT_IP_HEADER=none`
forces the shared bucket.

Each client has two buckets of 120 tokens refilling at 2 per second. The "live" bucket covers
network status, latest block and finality polling. The "investigation" bucket covers wallet,
transaction and history requests. An expensive investigation can then never stop the live views,
including those of other visitors sharing a bucket. A request's after-the-fact charge can leave a
bucket at most one full bucket in debt, so even the most expensive single request blocks that client's
investigations for about a minute at most.

How Solace treats the value (`src/lib/server/rateLimit.ts`):

- It must be exactly one valid IPv4 or IPv6 address. A comma-separated list, a port, brackets,
  out-of-range octets or any other malformed value falls back to the shared bucket. The same
  applies when the header is absent. That is strict, but it can never be used to bypass the limit.
- Raw client IPs are never logged or returned. Bucket keys are a salted hash of the IP. If the
  header is missing or malformed, the server logs one warning per process naming only the header
  and the reason, never the value.

### Manual step in the Vercel dashboard (when ready to deploy)

Not set in solace-new yet (as of 2026-12-02). When the owner approves the first production release:

1. Open the Solace project in the Vercel dashboard, then **Settings**, then **Environment Variables**.
2. Add a variable with key `SOLACE_CLIENT_IP_HEADER` and value `x-vercel-forwarded-for`.
3. Select the **Preview** and **Production** environments. Development is not needed: locally no
   edge sets the header and requests use the shared bucket.
4. Save. Environment variable changes apply to new deployments, so deploy (or redeploy) after adding it.
5. After deploying, check the runtime logs. A recurring
   `[ratelimit] x-vercel-forwarded-for is configured but the request's value was missing` warning
   would mean requests are not carrying the header.

## The agent workspace (no accounts)

Solace launches without accounts. Every visitor can open the workspace; agent connections and
investigations are stored in an anonymous workspace tied to the browser by a random, HttpOnly cookie
(only its SHA-256 is stored). More browsers can be attached with a single-use transfer link or a
recovery code (Settings › Browsers and recovery). Workspaces none of whose browsers has visited for
30 days are deleted with everything in them.
Without `DATABASE_URL`, a Vercel deployment still serves the public site, the example investigation
and the on-chain tools, but connecting an agent says workspaces are not available yet.

The variables are listed under [Production environment variables](#production-environment-variables).

Abuse limits (in memory, per server instance): new workspaces per client (20 per hour; 500 per hour
overall when clients cannot be told apart), at most 5 agent connections per workspace, and
per-workspace and per-client limits on connecting, verifying and investigating. Per-client limits use
the client identity described above (`x-vercel-forwarded-for` on Vercel).

Never set `SOLACE_ALLOW_LOCAL_AGENT_URL` outside tests and local development (it is ignored on Vercel).

### Agent integrations

OpenHands Cloud is the only connectable integration and is marked experimental: it follows the
published OpenHands Cloud API reference but has not yet been verified against a live account. Solace
only calls `https://app.all-hands.dev` with a user's key (no arbitrary URLs, so the server cannot be
pointed at internal addresses) and only sends read requests.
