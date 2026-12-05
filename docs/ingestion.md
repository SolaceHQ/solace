# SDK ingestion contract: `solace.ingest.v1`

Status: **experimental public beta, enabled on www.solace.fast** (since 5 December 2026) with self-serve
admission: anyone can enable SDK ingestion for a workspace from its SDK page after accepting the
[terms](https://www.solace.fast/terms) and [privacy policy](https://www.solace.fast/privacy), within the
admission caps below. All limits below are **provisional** (see [Capacity and limits](#capacity-and-limits)).

The single source of truth is `src/lib/ingest/contract.ts`. The JSON Schema
[`docs/ingest/solace.ingest.v1.schema.json`](ingest/solace.ingest.v1.schema.json) is generated from it.
A unit test fails if the committed schema drifts, if an example in `docs/ingest/examples/` stops
validating, or if this document misses an event type or error code. The Python SDK's tests validate
everything it sends against the same JSON Schema.

## Overview

```
agent code ─► Solace SDK ─► POST /api/v1/ingest ─► ingest_events ─► SDK adapter ─► NormalizedRun ─► buildReport() ─► investigation
              (bounded queue,   (limits, key, quotas,  (raw, 7 days)    (adapters/sdk.ts)                 (same as OpenHands)  (30 days)
               redaction)        validation, capture
                                 enforcement, redaction)
```

SDK runs and OpenHands conversations become the same kind of investigation through the same
analysis. The OpenHands integration is unchanged; its reports are pinned byte for byte by
`src/lib/agents/__golden__`.

## Enabling (operators)

| Variable | Effect |
|---|---|
| `SOLACE_INGEST_ENABLED=1` | Turns the endpoint and the SDK section of the workspace on. Unset: `/api/v1/ingest` answers `INGEST_DISABLED` (404) and no keys can be created. The kill switch for everyone. |
| `SOLACE_INGEST_ADMISSION=open` | Opens self-serve admission: on its SDK page, a workspace's browser accepts the terms and privacy policy and is admitted at once (`ingest_admissions`, with the accepted terms version). Unset: no new self-serve admissions (existing admissions stay valid). |
| `SOLACE_INGEST_WORKSPACES` | Operator allowlist: comma-separated workspace ids admitted without self-serve sign-up, or `*` for all. `none` or empty: none. |
| `SOLACE_INGEST_BLOCKED` | Comma-separated workspace ids refused at once, whatever their admission (keys answer `INGEST_NOT_ENABLED`, sign-up is refused). |
| `SOLACE_INGEST_*` limits | Override the provisional limits (see `src/lib/ingest/limits.ts`). |

### Admission

A workspace may create keys and ingest when ingestion is enabled, it is not blocked, and it is either on
the operator allowlist or self-admitted. Self-serve admission (`src/lib/ingest/admission.ts`,
`joinSdkAction`) is bounded:

| Limit | Default | Enforced |
|---|---|---|
| Sign-ups per client per hour | 5 (50 when clients cannot be told apart) | in memory, per instance |
| Sign-ups per UTC day, whole service (`SOLACE_INGEST_DAILY_ADMISSIONS`) | 25 | durable counter (`ingest_admission_usage`) that survives workspace deletion |
| Admitted workspaces at once (`SOLACE_INGEST_MAX_WORKSPACES`) | 100 | durable, checked with the daily cap in one transaction serialised across the service |
| Bot check | Cloudflare Turnstile, when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set | per sign-up |

Admission grants nothing else: keys stay write-only and scoped to their workspace, and every quota,
storage ceiling and redaction pass below applies. An admission is deleted with its workspace (expiry after
30 days without a visit, or deletion in Settings).
| `SOLACE_INGEST_*` limits | Override the provisional limits (see `src/lib/ingest/limits.ts`). |

## Authentication: ingestion keys

- Format: `solace_ik_` followed by 43 base64url characters (256 random bits).
- Created on the workspace's SDK page (`/app/sdk`) by the browser that owns the workspace. The full key is
  shown **once**. Only its SHA-256 is stored, together with a short prefix so it can be recognised.
- Sent as `Authorization: Bearer <key>`.
- **Write-only.** A key authenticates exactly one operation: adding events to its own workspace. No
  page or API accepts a key for reading. The ingest response contains only counts and per-event
  rejection codes for the events in that request. A key can never address another workspace: the
  workspace comes from the key, never from the request.
- **Revocation** takes effect on the next request. **Rotation** creates a key with the same label and
  revokes the old one in one step. At most 3 active keys per workspace.
- Keys stop working when their workspace expires and are deleted with it.

## Request

`POST /api/v1/ingest`, `Content-Type: application/json`, body at most 512,000 bytes.

### Envelope

| Field | Type | Notes |
|---|---|---|
| `schema` | `"solace.ingest.v1"` | Required. Anything else is `INVALID_ENVELOPE`. |
| `sdk` | `{ name, version }` | Sending SDK, e.g. `solace-python` / `0.1.0`. |
| `sent_at` | RFC 3339 timestamp | When the batch was sent (informational). |
| `capture` | `{ inputs, outputs, errors, messages }` booleans | What the sending process captures. Stored with each run and stated in its report. |
| `delivery` | `{ process_id, sent_events?, dropped? }` | Optional. The process's cumulative delivery health: `dropped` counts by reason (`queue_full`, `retries_exhausted`, `rejected`, `oversize`, `auth`, `disabled`, `quota`, `shutdown`). `auth` means the key was refused; `disabled` means ingestion was not enabled (on the deployment, or for the workspace). Shown on the key in the dashboard. |
| `events` | array, 1 to 200 | Each event is validated on its own. |

The whole body may be nested at most 8 levels deep (the contract needs 4). Deeper bodies are refused
with `INVALID_ENVELOPE` before any recursive processing.

Unknown fields anywhere are ignored, never an error. Optional fields may be added within v1;
anything else is a new version (`solace.ingest.v2`), and both would be accepted during a published
deprecation window.

### Events

Common fields (all required):

| Field | Type | Notes |
|---|---|---|
| `event_id` | 8–64 chars `[A-Za-z0-9_.:-]` | Unique per workspace. **The idempotency key.** SDKs use random UUIDs. |
| `run_id` | 1–128 chars, same alphabet | The run the event belongs to. |
| `seq` | integer 0–1,000,000 | Per-run emission order, assigned by the SDK from 0. Gaps are reported. |
| `ts` | RFC 3339 with offset (`Z` or `±hh:mm`) | When it happened, by the agent host's clock. Accepted range: last 7 days to 24 hours ahead of the server clock. |
| `type` | one of the types below | |

Fields marked **content** carry text from the agent's work. SDKs send them only when the developer
enables capture for that category, and redact them first. Everything else is structural.

| Type | Fields |
|---|---|
| `run.start` | `name` (1–200), `agent?` (1–100, groups runs), `model?`, `tags?` (≤ 20 structural labels, values ≤ 200 chars) |
| `run.end` | `status`: `succeeded` \| `failed` \| `cancelled`; `error?`; `dropped?`: events of this run the SDK dropped, as known at the end |
| `tool.start` | `span_id`, `tool` (1–100), `kind?`: `function` \| `shell` \| `http` \| `file` \| `llm` \| `other`; **content** `target?` (≤ 1,000), **content** `input?` (≤ 8,000); `fingerprint?` (see below) |
| `tool.end` | `span_id`, `status`: `succeeded` \| `failed` \| `rejected`; `error?`; `exit_code?`; `timed_out?`; `rejected_by?`: `user` \| `policy`; **content** `output?` (≤ 8,000) |
| `message` | `role`: `user` \| `assistant` \| `system` \| `tool`; **content** `text` (1–8,000). Sent only when messages are captured. |
| `error` | `error` (required); `fatal?`: true when it ended the run |

`error` objects: `type?` (error class, e.g. `PermissionError`), `code?` (e.g. `EACCES`), **content**
`message?` (≤ 2,000, sent only when errors are captured).

`fingerprint`: 32 lowercase hex characters, HMAC-SHA-256 of the call's target and input under a random
key generated per run and never sent. It is equal for identical calls within one run and reveals
nothing about them. It lets Solace recognise repeated calls (retries) when content is not captured.

A batch may mix runs. Events need not arrive in order; they are ordered by `seq`, then `ts`, then
`event_id`.

## Response

### 200: batch processed

```json
{
  "schema": "solace.ingest.v1",
  "accepted": 5,
  "duplicates": 1,
  "rejected": [{ "index": 6, "event_id": "evt_…", "code": "INVALID_EVENT", "message": "ts: Invalid ISO datetime" }],
  "min_flush_interval_ms": 10000
}
```

- `accepted`: newly stored events.
- `duplicates`: events already stored with identical content (safe retries). Not stored again; not errors.
- `rejected`: every event that was not stored, with its position, id and code. A 200 can contain
  rejections; SDKs count them as dropped (`rejected`). None is worth retrying unchanged.
- `min_flush_interval_ms`: SDKs must not send more often than this.
- `content_removed` (only when non-zero): content fields the server removed because the envelope's
  `capture` did not declare them (see [Content capture and redaction](#content-capture-and-redaction)).
  A correct SDK never causes this; it signals a client bug.

Per-event rejection codes:

| Code | Meaning |
|---|---|
| `INVALID_EVENT` | Fails validation; the message names the field. |
| `EVENT_TOO_LARGE` | Serialised event over 32,768 bytes. |
| `TIMESTAMP_OUT_OF_RANGE` | `ts` older than 7 days or more than 24 hours ahead. |
| `EVENT_ID_CONFLICT` | The `event_id` is already stored with different content. The first version is kept. |
| `RUN_CLOSED` | The run ended more than 24 hours ago (see late events). |
| `RUN_EVENT_LIMIT` | The run already holds 2,000 events. |
| `WORKSPACE_EVENT_QUOTA` | The workspace stores 5,000 events (within retention). |
| `WORKSPACE_STORAGE_QUOTA` | The workspace stores 5 MB of events (within retention). |
| `CONTENT_NOT_DECLARED` | A `message` event, but the envelope's `capture.messages` is false. |

### Errors (whole request refused)

Same shape as the rest of the API: `{ "error": { "code", "message", "retryAfterSeconds?" } }`, with a
`Retry-After` header when retrying later can succeed.

| Code | Status | Retry? | Meaning |
|---|---|---|---|
| `INGEST_DISABLED` | 404 | no | Ingestion is not enabled on this deployment. Checked before the key, so it says nothing about the key. SDKs stop sending and count events as `disabled`, not `auth`. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | no | Not `application/json`. |
| `PAYLOAD_TOO_LARGE` | 413 | no | Body over 512,000 bytes. Send smaller batches. |
| `UNAUTHENTICATED` | 401 | no | Key missing, malformed, unknown or revoked, or its workspace expired. SDKs stop sending and count events as `auth`. |
| `INGEST_NOT_ENABLED` | 403 | no | The key is valid but its workspace is not admitted (no self-serve admission, not on the allowlist, or blocked). Enable ingestion on the workspace's SDK page. SDKs stop sending and count events as `disabled`. |
| `INVALID_JSON` | 400 | no | Body is not JSON. |
| `INVALID_ENVELOPE` | 400 | no | Envelope fails validation (wrong `schema`, missing `capture`, no events, ...). |
| `TOO_MANY_EVENTS` | 400 | no | More than 200 events. |
| `RATE_LIMITED` | 429 | yes | Too many requests: over 120 a minute from this client, over 20 failed authentications in 10 minutes from this client (checked before any key lookup), or over 30 a minute with this key. All per server instance. |
| `QUOTA_EXCEEDED` | 429 | yes | The workspace used its 500 requests for the day (UTC). `Retry-After`: until midnight UTC. Refused requests do not count towards the service's monthly budget. |
| `INGEST_PAUSED` | 503 | yes | The service's monthly request capacity or storage ceiling is used up. |
| `INTERNAL` | 500 | yes | Unexpected server error, or the batch could not be stored. Nothing from the batch was kept; retry it (`Retry-After`: 5 s). |

Request-level refusals after authentication are recorded on the key ("last rejection"), so they are
visible in the dashboard even when the SDK's logs are not.

## Idempotency, ordering and timestamps

- `(workspace, event_id)` is unique. Re-sending an event is safe: identical content is acknowledged as
  a duplicate; different content under the same id is `EVENT_ID_CONFLICT` and the stored version is
  kept. Concurrent requests carrying the same event store it once.
- Order within a run comes from `seq` (then `ts`, then `event_id`). Missing sequence numbers and
  reused ones are stated in the report.
- Timestamps come from the agent host. Events more than 5 minutes ahead of the server clock are
  accepted and reported as possible clock skew. Durations are measured between a call's start and end.

## Run completion and late events

- **The first `run.end` wins.** It is recorded with a conditional update (`end_event_id` is set only
  while empty). A later `run.end` with a different id is stored, ignored and disclosed in the report
  ("N further run end events were received and ignored"). Re-sending the same `run.end` is a duplicate.
- **Building is idempotent.** One investigation per run (the run row holds its id, set once). Every
  accepted batch increments the run's `events_version`. A build records the version it read, and its
  write is a single statement that succeeds only if that version is newer than the one already
  built, so repeated or concurrent builds never replace a newer report with an older one.
  Reconstruction is deterministic.
- The investigation is built when the run's end arrives, after the ingest response has been sent
  (Next.js `after()`), so a large build never delays or fails the request. If that background build does
  not complete (the function is stopped, or it fails), the run stays due and is built the next time the
  workspace's SDK or investigations page is opened (a few due runs per visit).
- **Late events** (after the end arrived): accepted for 24 hours, marked late, and the report is rebuilt
  (at most once a minute: after the next ingest request, or when the investigation or the SDK or
  investigations page is opened) and says
  "updated with N events received after the run's end". After 24 hours: `RUN_CLOSED`, which the SDK
  counts as dropped.
- **No `run.start`:** the run is created from its first event; the name falls back to the run id.
- **No `run.end`:** the run shows as *in progress*, then as *no end received* after 60 minutes without
  events. Anyone in the workspace can "Investigate now": the report's outcome is *unknown* and it says
  why. If the end arrives later (within retention), the same investigation is rebuilt.

## Content capture and redaction

- **Off by default.** With capture off, the SDK sends structure only: run, tool and span names; kinds;
  timings; statuses; exit codes; error types and codes; fingerprints. No inputs, outputs, messages,
  targets or error messages.
- Developers opt in globally or per category (`inputs`, `outputs`, `errors`, `messages`). Per call, capture can only be turned off, so a report's "not captured" statement is always true.
- **Redaction is on by default** whenever anything is captured. It covers common secret formats:
  bearer and basic credentials, API keys, private keys, JWTs, passwords in URLs, cloud keys, and
  `password=` / `token=` style pairs. A developer can add a redactor; disabling redaction requires an
  explicit setting.
- **The server enforces the declaration and redacts again.** It cannot verify what a client did, so it
  does not trust it (`src/lib/ingest/sanitize.ts`):
  - Content fields the envelope did not declare are removed before storage: `target` and `input`
    unless `inputs`, `output` unless `outputs`, error `message` unless `errors`. The response counts
    them (`content_removed`). A `message` event without `messages` declared is refused
    (`CONTENT_NOT_DECLARED`). So a report that says capture was off really holds no content.
  - Every content field that is kept, and every name (run, agent, model, tool, tag values), passes
    through the same redaction patterns as the Python SDK (`src/lib/ingest/redact.ts`). Both
    implementations are tested against one shared case file, `docs/ingest/redaction-cases.json`.
  - A run's recorded capture is the union of what its batches declared, so the report's statement
    covers every batch.
- Content is shortened by the SDK (4,000 characters by default) before sending; the server's hard caps
  are in the event table above.
- **Neither pass is a guarantee.** Both match known secret patterns and can miss secrets in other
  formats. Solace cannot confirm what the client removed (or whether its redaction ran), only what the
  server's own pass removed. Reports with captured content say exactly this: text was redacted in two
  passes (SDK, then server), pattern matching can miss secrets, and the result is not independently
  verified.
- The report states what was and was not captured.
  - With capture off, categories that come from output text (test failures, "permission denied" in
    output) are only available when the error type or code names them (`PermissionError`, `EACCES`,
    `FileNotFoundError`, `TimeoutError`, `ConnectionRefusedError`, ...).
  - A generic error type is never mapped to a specific category.

## Delivery observability

Nothing is dropped silently:

- **SDK:**
  - `stats()` counts queued, sent, failed and dropped events by reason.
  - Warnings are logged through the `solace` logger: the first time each problem occurs, then a summary
    at most once a minute.
  - `on_error` and `on_drop` callbacks are available.
  - `flush()` returns delivered / pending / dropped counts.
  - With `strict=True`, `flush()` raises on loss.
- **Envelope:** the SDK reports its cumulative drop counts (`delivery`). Each run's `run.end` carries
  the run's own drop count.
- **Server:**
  - Per-event rejections are returned and counted on the key: accepted, duplicates, rejected, last
    rejection, last used.
  - Request-level refusals are recorded on the key.
  - Sequence gaps reveal loss even when the SDK could not report it (crash, lost `run.end`).
- **Reports** state missing sequence numbers, SDK-reported drops, late events and conflicting ends.

## Quotas and retention

All values are **provisional**, deliberately conservative (the storage and request ceilings are the
owner-approved invite-only limits, kept unchanged for the public beta: more workspaces share the same
service-wide capacity), and configurable (`src/lib/ingest/limits.ts`; environment variable in brackets).

| Scope | Limit | Value | Enforced |
|---|---|---|---|
| Per client, before any key lookup | Requests per minute (`SOLACE_INGEST_CLIENT_RPM`) | 120 | in memory, per instance |
| Per client, before any key lookup | Failed authentications per 10 minutes (`SOLACE_INGEST_AUTH_FAILURES`) | 20; past it, keys are not looked up | in memory, per instance |
| Per request | Body (`SOLACE_INGEST_MAX_BODY_BYTES`) / events (`SOLACE_INGEST_MAX_BATCH`) / one event (`SOLACE_INGEST_MAX_EVENT_BYTES`) | 512,000 B / 200 / 32,768 B | per request |
| Per request | Nesting depth | 8 | per request |
| Per request | Event timestamp window | 7 days back, 24 hours ahead | per event |
| Per key | Requests per minute (`SOLACE_INGEST_KEY_RPM`) | 30 | in memory, per instance (burst only) |
| Per workspace | Active keys (`SOLACE_INGEST_MAX_KEYS`) | 3 | durable (exact, serialised per workspace) |
| Per run | Events (`SOLACE_INGEST_MAX_RUN_EVENTS`) | 2,000 | durable |
| Per run | Late events after `run.end` (`SOLACE_INGEST_LATE_GRACE_HOURS`) | 24 hours, then `RUN_CLOSED` | durable |
| Per workspace | Events stored (`SOLACE_INGEST_WORKSPACE_EVENTS`) | 5,000 | durable (counted within retention) |
| Per workspace | Bytes stored (`SOLACE_INGEST_WORKSPACE_BYTES`) | 5 MB | durable |
| Per workspace | Requests per UTC day (`SOLACE_INGEST_WORKSPACE_DAILY_REQUESTS`) | 500 | durable atomic counter (`ingest_usage`); checked before the monthly budget |
| Whole service | Authenticated requests per UTC month (`SOLACE_INGEST_GLOBAL_MONTHLY_REQUESTS`) | 30,000 (3% of Vercel Hobby's invocations; protects its 4 active CPU-hours) | durable atomic counter, counting requests within their workspace's daily quota; then `INGEST_PAUSED` |
| Whole service | Events stored (`SOLACE_INGEST_GLOBAL_EVENTS`) | 25,000 (5 workspaces × 5,000) until Neon's storage limit is confirmed | count cached 60 s per instance; then `INGEST_PAUSED` |
| Whole service | Bytes stored (`SOLACE_INGEST_GLOBAL_BYTES`) | 25,000,000 (5 workspaces × 5 MB), so open admission cannot raise stored bytes beyond the invite-only bound | sum cached 60 s per instance; then `INGEST_PAUSED` |
| SDK | Flush interval (`SOLACE_INGEST_MIN_FLUSH_MS`) | at least 10 s, or 200 events | advertised in every response |
| Retention | Raw events and run records (`SOLACE_INGEST_RETENTION_DAYS`) | 7 days after receipt | housekeeping |
| Retention | SDK investigation reports (`SOLACE_SDK_REPORT_RETENTION_DAYS`) | 30 days after the report was first built | hidden at once, deleted by housekeeping |

**Which limits are exact.** A batch is stored in one database transaction, serialised per workspace by
a transaction-scoped advisory lock: the idempotency check, the per-workspace and per-run quota checks,
the event inserts, the run updates and the key and usage counters all happen together or not at all.
Concurrent requests for one workspace therefore never overshoot its event, byte or per-run quota, and a
failed write keeps nothing (`INTERNAL`, retryable; a retry is stored as new, not as duplicates). Creating
a key is serialised the same way, so a workspace never has more than 3 active keys. Different workspaces
do not wait for each other. The in-memory limits (requests per minute) are per server instance and
multiply by the number of instances; the global storage ceiling is a count cached for 60 s per instance,
so it can overshoot by what arrives in that time. The global monthly request counter is exact.

**How the request limits and the storage limits relate.** They limit different things and do not bound
each other. All figures below follow from the code (`src/lib/ingest/limits.ts`, `service.ts`):

- **Requests.** A workspace may make 500 requests per UTC day; the service accepts 30,000 per UTC month
  in total. The workspace's daily quota is checked first, and only requests within it are counted towards
  the monthly total. The request that would be number 30,001 of the month is refused (`INGEST_PAUSED`).
  **Two workspaces at their daily maximum for 30 days use the whole monthly allowance**
  (2 × 500 × 30 = 30,000); three would use it in 20 days, five in 12. Once it is used up, every
  workspace is paused until the next month (UTC).
- **Requests do not limit storage.** One request carries up to 200 events, so 500 requests can offer up
  to 100,000 events a day. What limits storage is the per-workspace quota: 5,000 events **and**
  5,000,000 bytes of serialised events, whichever is reached first (5,000 events of up to 1,000 bytes
  each fit both; with larger events the byte quota is reached first, after 152 events at the 32,768-byte
  maximum). A workspace can reach its storage quota in 25 full batches.
- **Storage does not stop requests.** After a workspace's storage quota is reached, its requests are
  still accepted (`200`, with each new event rejected as `WORKSPACE_EVENT_QUOTA` or
  `WORKSPACE_STORAGE_QUOTA`), and they still count towards the daily and monthly request limits. The
  Python SDK counts those events as dropped (`rejected`) and keeps sending while its agents produce
  events, so a workspace whose storage is full can keep using up to 500 requests a day until retention
  frees space.
- **The global storage ceiling (25,000 events)** counts every stored SDK event in every workspace,
  invited or not, until housekeeping deletes it. 25,000 is exactly five workspaces at their 5,000-event
  quota, so with five or fewer workspaces holding events the per-workspace quotas are reached first and
  the ceiling never applies. It can apply when more than five workspaces hold events within retention
  (for example after the invite list changes: a removed workspace's events stay until they expire), and,
  because the count is cached for 60 s per instance, it can be exceeded by what arrives in that time.
  Requests it refuses (`INGEST_PAUSED`, retry after an hour) do count towards the monthly total.
- **Storage frees over time; request limits reset on the calendar.** Raw events are deleted 7 days after
  receipt (`SOLACE_INGEST_RETENTION_DAYS`) by housekeeping, which runs at most every 10 minutes per
  server instance when there is traffic, so expired events still count until that run deletes them.
  Daily request quotas reset at midnight UTC and the monthly total on the 1st (UTC).

**Retention is enforced in two ways:**

- **Reads:** an SDK report past its retention is never shown (lists, the report page, signals,
  overview), even before it is deleted.
- **Deletion:** housekeeping (`src/lib/ingest/retention.ts`) deletes, in bounded batches:
  - expired workspaces;
  - raw events and run records past retention;
  - SDK reports past retention, together with their run's remaining raw data, so a deleted report
    can never be rebuilt;
  - usage rows older than 90 days;
  - used or expired transfer links.

  It does **not** depend on ingest traffic. It runs after workspace page loads (scheduled after the
  response is sent), after ingest requests (also after the response), and when a workspace is created. Each server instance runs
  it at most once per 10 minutes, repeating batches until done or 5 seconds have passed.

  If the site has no visitors at all, nothing runs. Nothing is shown in that case either, and
  deletion catches up on the next visit. A Vercel cron job would make deletion strictly periodic: it
  is free on Hobby but changes production configuration, so it needs the owner's approval.

OpenHands investigations are not affected by report retention. They are kept with the workspace, as
before.

**Workspace lifetime.** SDK ingestion **never** extends a workspace's lifetime. Only the workspace's
browsers do:

- Any visit by a browser attached to the workspace slides the expiry (cookie and database) to 30 days
  from the visit. The database is updated at most once a day per browser.
- An orphaned workspace, whose browsers are all gone, expires 30 days after the last visit, however
  much its agents keep sending. Attaching a browser with a link or code does not extend it either.
- On expiry, its keys stop working (`UNAUTHENTICATED`) and everything is deleted.

## Workspace recovery and transfer

Solace keeps its anonymous model: no accounts, no email, no personal data. Implemented in
`src/lib/workspace/sessions.ts`. The page is `/app/recover`; the controls are under **Settings ›
Browsers and recovery**.

- **Browsers are sessions.** Each attached browser has its own random cookie token, stored as a SHA-256
  hash in `workspace_sessions`.
  - The first browser's session uses the same hash as `workspaces.token_hash`, so cookies issued before
    this change keep working. The migration creates one for every existing workspace.
  - A workspace created by the previous release during a rolling deploy is recognised by its own
    token hash, and only while it has no sessions at all, so a revoked browser can never come back
    that way.
- **Transfer link (primary):**
  - Created in Settings by an attached browser. Single use, valid 15 minutes.
  - Creating a new link invalidates the previous unused one.
  - The token is in the URL fragment (`/app/recover#t=…`). Browsers never send the fragment to a
    server, so the token is not logged and does not leak in a `Referer` header.
  - The recover page reads it, removes it from the address bar, and attaches only when the visitor
    confirms.
- **Recovery code (opt-in backup):**
  - 140 random bits, shown once as seven groups of four Crockford base32 characters.
  - Single use; creating a new code invalidates the old one.
  - Typing is forgiving: case, spaces and dashes are ignored; O, I and L are read as 0, 1 and 1.
- **Consumption is atomic.** A single conditional update marks a link or code used, so it attaches at
  most one browser even when used concurrently. The attached browser gets a new token of its own; the
  link or code is never a cookie.
- **Protections:**
  - Attempts are limited to 10 per 15 minutes per client and 500 overall.
  - The form is checked by Turnstile when it is configured.
  - Only hashes are stored.
  - Every attach adds an activity entry ("A new browser was attached with a transfer link (Chrome on
    macOS)"), and creating a link or code is recorded too.
  - Settings lists the attached browsers, with **Revoke**, **Revoke all other browsers**, and **Detach
    this browser** (only while another browser remains). A revoked browser's cookie stops working on
    its next request.
  - When the workspace's first browser is revoked, `workspaces.token_hash` is replaced by the hash of a
    discarded random value, so even the previous release (after a rollback) cannot recognise it.
- **A browser that already holds a workspace** is asked to confirm. On confirmation it leaves that
  workspace, which stays with its other browsers or until it expires, and joins the new one. An
  activity entry is added to both.
- **Holder model:** whoever holds a valid link or code gets the workspace, and the interface says so
  wherever links and codes are created or used.
- Browser labels are coarse ("Chrome on macOS"), derived from the User-Agent when the browser is
  attached. No IP address or full User-Agent is stored.

## Capacity and limits

Hosting constraints were verified on 2026-12-03 against Vercel's published Hobby limits and terms:

- per month: 1M function invocations, 4 h active CPU, 100 GB transfer;
- 4.5 MB request body;
- Hobby is for **personal, non-commercial use only**.

Every ingest request is one invocation. The global monthly cap of 30,000 uses at most 3% of the
invocation allowance; it is set this low because active CPU (4 hours a month, shared with the whole
site) is the tighter limit. Requests refused before authentication (per-client limits, bad
keys) are invocations too but are not counted by that cap. The per-client limits bound them per
client, not across many clients, so a distributed flood is a platform-level concern (Vercel's
firewall), not something the application can prevent.

**Neon limits are not verified.** neon.com is blocked by this environment's network policy, so the
free-plan storage and compute limits must be confirmed from the Neon console. What the code bounds is
the serialised size of stored events: at most 5,000,000 bytes per workspace, so at most 25,000,000
bytes for five workspaces. The space this takes in the database (the `jsonb` encoding, row and index
overhead) and the space taken by investigation reports (kept 30 days) have **not been measured**; check
the database size in the Neon console after the first beta week before raising any limit.

**Still open for the public beta** (production ingestion was enabled on 2026-12-05 on the owner's
explicit approval, with the ceilings above unchanged):

1. confirm Neon's plan limits, and check the database size after the first week;
2. decide whether the service stays on Vercel Hobby (non-commercial use) or moves to paid plans (needs approval);
3. because more workspaces now share the same ceilings, one heavy workspace can bring the service to
   `INGEST_PAUSED` for everyone until retention frees space or the month ends; raise the ceilings only
   after 1 and 2.

## Data model

All tables were added idempotently and are additive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT
EXISTS`, an idempotent backfill). `investigations.source` is new and `NULL` for OpenHands. The
migration is tested against the production schema of 381a8c9 (`src/lib/db/migration.test.ts`):
existing rows unchanged, idempotent, existing cookies keep working, and the previous release's queries
still work on the migrated database (rollback).

| Table | Contents |
|---|---|
| `ingest_keys` | Key hash, prefix, label, revoked/used times, accepted/duplicate/rejected counters, last rejection, last SDK delivery report |
| `ingest_runs` | One row per (workspace, run): name, agent, model, capture, first end, conflicting ends, late events, counters, `events_version` / `built_version`, investigation id |
| `ingest_events` | Raw events (validated, unknown fields stripped), unique on (workspace, event id), with a content hash |
| `ingest_usage` | Requests, accepted/rejected events and bytes per workspace per UTC day |
| `ingest_global_usage` | Requests per UTC month for the whole service |
| `workspace_sessions` | One row per attached browser: token hash, how it was attached, coarse label, created / last seen / revoked |
| `workspace_transfers` | Transfer links and recovery codes: hash, kind, expiry, used time |

Deleting or expiring a workspace deletes its sessions, transfers, keys, runs, events and usage (`ON DELETE CASCADE`).
