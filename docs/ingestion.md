# SDK ingestion contract: `solace.ingest.v1`

Status: **experimental, invite-only beta, not enabled in production.** All limits below are
**provisional** (see [Capacity and limits](#capacity-and-limits)).

The single source of truth is `src/lib/ingest/contract.ts`. The JSON Schema
[`docs/ingest/solace.ingest.v1.schema.json`](ingest/solace.ingest.v1.schema.json) is generated from it.
A unit test fails if the committed schema drifts, if an example in `docs/ingest/examples/` stops
validating, or if this document misses an event type or error code. The Python SDK's tests validate
everything it sends against the same JSON Schema.

## Overview

```
agent code ─► Solace SDK ─► POST /api/v1/ingest ─► ingest_events ─► SDK adapter ─► NormalizedRun ─► buildReport() ─► investigation
              (bounded queue,   (key, quotas,         (raw, 14 days)   (adapters/sdk.ts)                 (same as OpenHands)
               redaction)        validation)
```

SDK runs and OpenHands conversations become the same kind of investigation through the same
analysis. The OpenHands integration is unchanged; its reports are pinned byte for byte by
`src/lib/agents/__golden__`.

## Enabling (operators)

| Variable | Effect |
|---|---|
| `SOLACE_INGEST_ENABLED=1` | Turns the endpoint and the SDK section of the workspace on. Unset: `/api/v1/ingest` answers `INGEST_DISABLED` (404) and no keys can be created. **Not set in production.** |
| `SOLACE_INGEST_WORKSPACES` | Invite list: comma-separated workspace ids allowed to create keys and ingest, or `*` for all. Empty: none. A workspace's id is shown on its SDK page. |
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
  revokes the old one in one step. At most 5 active keys per workspace.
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
| `delivery` | `{ process_id, sent_events?, dropped? }` | Optional. The process's cumulative delivery health: `dropped` counts by reason (`queue_full`, `retries_exhausted`, `rejected`, `oversize`, `auth`, `quota`, `shutdown`). Shown on the key in the dashboard. |
| `events` | array, 1 to 200 | Each event is validated on its own. |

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

Per-event rejection codes:

| Code | Meaning |
|---|---|
| `INVALID_EVENT` | Fails validation; the message names the field. |
| `EVENT_TOO_LARGE` | Serialised event over 32,768 bytes. |
| `TIMESTAMP_OUT_OF_RANGE` | `ts` older than 7 days or more than 24 hours ahead. |
| `EVENT_ID_CONFLICT` | The `event_id` is already stored with different content. The first version is kept. |
| `RUN_CLOSED` | The run ended more than 24 hours ago (see late events). |
| `RUN_EVENT_LIMIT` | The run already holds 2,000 events. |
| `WORKSPACE_EVENT_QUOTA` | The workspace stores 10,000 events (within retention). |
| `WORKSPACE_STORAGE_QUOTA` | The workspace stores 10 MB of events (within retention). |

### Errors (whole request refused)

Same shape as the rest of the API: `{ "error": { "code", "message", "retryAfterSeconds?" } }`, with a
`Retry-After` header when retrying later can succeed.

| Code | Status | Retry? | Meaning |
|---|---|---|---|
| `INGEST_DISABLED` | 404 | no | Ingestion is not enabled on this deployment. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | no | Not `application/json`. |
| `PAYLOAD_TOO_LARGE` | 413 | no | Body over 512,000 bytes. Send smaller batches. |
| `UNAUTHENTICATED` | 401 | no | Key missing, malformed, unknown or revoked, or its workspace expired. SDKs stop sending. |
| `INGEST_NOT_ENABLED` | 403 | no | The workspace is not on the beta invite list. SDKs stop sending. |
| `INVALID_JSON` | 400 | no | Body is not JSON. |
| `INVALID_ENVELOPE` | 400 | no | Envelope fails validation (wrong `schema`, missing `capture`, no events, ...). |
| `TOO_MANY_EVENTS` | 400 | no | More than 200 events. |
| `RATE_LIMITED` | 429 | yes | Over 60 requests a minute with this key (per server instance). |
| `QUOTA_EXCEEDED` | 429 | yes | The workspace used its 2,000 requests for the day (UTC). `Retry-After`: until midnight UTC. |
| `INGEST_PAUSED` | 503 | yes | The service's monthly request capacity or storage ceiling is used up. |
| `INTERNAL` | 500 | yes | Unexpected server error. |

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
- The investigation is built when the run's end arrives.
- **Late events** (after the end arrived): accepted for 24 hours, marked late, and the report is rebuilt
  (at most once a minute: on the next ingest request or when the investigation is opened) and says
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
  explicit setting. Redaction is pattern-based and can miss secrets, and the report says so.
- Content is shortened by the SDK (4,000 characters by default) before sending; the server's hard caps
  are in the event table above.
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

All values are provisional and configurable (`src/lib/ingest/limits.ts`).

| Limit | Value | Enforced |
|---|---|---|
| Body / events per batch / event size | 512,000 B / 200 / 32,768 B | per request |
| Events per run | 2,000 | durable |
| Events stored per workspace | 10,000 | durable (counted within retention) |
| Bytes stored per workspace | 10 MB | durable |
| Requests per workspace per day (UTC) | 2,000 | durable (`ingest_usage`) |
| Requests per key per minute | 60 | in memory, per server instance (burst only) |
| Requests per month, whole service | 500,000 | durable (`ingest_global_usage`); then `INGEST_PAUSED` |
| Events stored, whole service | 400,000 | count cached 60 s; then `INGEST_PAUSED` |
| SDK flush interval | ≥ 10 s or 200 events | advertised in every response |
| Raw event retention | 14 days after receipt | deleted in bounded batches by the ingest endpoint |

Reports (investigations) are kept with the workspace. Raw events and run records are deleted after
retention, so a run can no longer be rebuilt after 14 days.

**Workspace lifetime.** SDK ingestion **never** extends a workspace's lifetime. Only the workspace's
browser does:

- Any visit by the browser that holds the workspace cookie slides the expiry (cookie and database) to
  30 days from the visit. The database is updated at most once a day.
- An orphaned workspace, whose browser is gone, expires 30 days after that browser's last visit,
  however much its agents keep sending.
- On expiry, its keys stop working (`UNAUTHENTICATED`) and everything is deleted.

## Workspace recovery and transfer (decision)

Solace keeps its anonymous model: no accounts, no email, no personal data. The design below is
approved in principle but **not implemented in this beta**. It needs the owner's go-ahead because it
changes how browsers are attached to workspaces.

- **Per-browser sessions:** a `workspace_sessions` table (hash, created, last seen, revoked) replaces the
  single token per workspace. Existing cookies are migrated as the first session.
- **Transfer link (primary):** an attached browser creates a single-use link valid for 15 minutes,
  stored as a hash. Opening it attaches the new browser with its own cookie.
- **Recovery code (opt-in backup):** a 128-bit code shown once and stored as a hash. Regenerating it
  invalidates the old one.
- **Protections:** `/app/recover` is rate-limited and protected by Turnstile. A visible activity entry
  ("A new browser was attached") is added. Settings lists the attached browsers, with revoke and
  "revoke all others".
- **Holder model:** whoever holds a valid link or code holds the workspace, and the UI says exactly that.

**Until then:** a beta workspace lives in one browser. If its cookie is lost, its keys keep working
until the workspace expires (30 days after the browser's last visit), but its data cannot be viewed.
The SDK page says this plainly.

## Capacity and limits

Hosting constraints were verified on 2026-12-03 against Vercel's published Hobby limits and terms:

- per month: 1M function invocations, 4 h active CPU, 100 GB transfer;
- 4.5 MB request body;
- Hobby is for **personal, non-commercial use only**.

The binding constraint is invocations: every ingest request is one. The global monthly cap of 500,000
leaves the site half the allowance.

**Neon limits are not verified.** neon.com is blocked by this environment's network policy, so the
free-plan storage and compute limits must be confirmed from the Neon console. The storage
ceiling assumes about 1 KB per stored event with content off and 2–4 KB with content on, so
400,000 events is about 0.4–1.6 GB. That may exceed a free plan; lower `SOLACE_INGEST_GLOBAL_EVENTS`
accordingly.

**Before any real production ingestion:**

1. confirm Neon's plan limits;
2. decide whether the beta is non-commercial (Hobby) or moves to paid plans (needs approval);
3. set the limits to fit;
4. only then set `SOLACE_INGEST_ENABLED` and `SOLACE_INGEST_WORKSPACES` in production.

## Data model

All tables were added idempotently and are additive. `investigations.source` is new and `NULL` for
OpenHands.

| Table | Contents |
|---|---|
| `ingest_keys` | Key hash, prefix, label, revoked/used times, accepted/duplicate/rejected counters, last rejection, last SDK delivery report |
| `ingest_runs` | One row per (workspace, run): name, agent, model, capture, first end, conflicting ends, late events, counters, `events_version` / `built_version`, investigation id |
| `ingest_events` | Raw events (validated, unknown fields stripped), unique on (workspace, event id), with a content hash |
| `ingest_usage` | Requests, accepted/rejected events and bytes per workspace per UTC day |
| `ingest_global_usage` | Requests per UTC month for the whole service |

Deleting or expiring a workspace deletes its keys, runs, events and usage (`ON DELETE CASCADE`).
