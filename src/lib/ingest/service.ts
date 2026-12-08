import "server-only";
import { createHash } from "node:crypto";
import { db, lockFor } from "@/lib/db";
import { defer } from "@/lib/server/defer";
import { throttle } from "@/lib/security/throttle";
import { clientKeyFrom } from "@/lib/server/rateLimit";
import { authenticateKey } from "./keys";
import { ingestEnabled, workspaceAdmitted } from "./admission";
import { buildDueRuns } from "./runs";
import { ingestLimits } from "./limits";
import { maybeRunHousekeeping } from "./retention";
import { exceedsDepth, sanitizeEvent } from "./sanitize";
import {
  envelope as envelopeSchema,
  ingestEvent,
  INGEST_SCHEMA,
  REQUEST_ERRORS,
  type IngestEvent,
  type IngestResult,
  type Rejection,
  type RejectionCode,
  type RequestErrorCode,
} from "./contract";
import { logError } from "@/lib/server/logError";

/**
 * POST /api/v1/ingest (solace.ingest.v1). See docs/ingestion.md for the contract.
 *
 * Order of checks: feature flag, per-client request limit, media type, size, per-client failed-auth
 * limit, key, workspace admission, burst limit, global monthly cap, global storage ceiling, workspace daily
 * quota, body depth, envelope; then each event on its own (validation, size, timestamp, capture
 * enforcement and redaction, idempotency, run state, quotas). Every refusal has a code; nothing is
 * dropped silently. Ingestion never extends a workspace's expiry: only its browser does.
 */
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra } });

function fail(code: RequestErrorCode, message: string, retryAfterSeconds?: number): Response {
  const retry = retryAfterSeconds !== undefined ? Math.max(1, Math.ceil(retryAfterSeconds)) : undefined;
  return json({ error: { code, message, ...(retry ? { retryAfterSeconds: retry } : {}) } }, REQUEST_ERRORS[code].status, retry ? { "retry-after": String(retry) } : {});
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const utcDay = (t = new Date()) => t.toISOString().slice(0, 10);
const utcMonth = (t = new Date()) => t.toISOString().slice(0, 7);
const secondsToNextDay = (t = new Date()) => (Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1) - t.getTime()) / 1000;
const secondsToNextMonth = (t = new Date()) => (Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1) - t.getTime()) / 1000;

// Per-instance cache of the global stored-event count.
const g = globalThis as unknown as { __solaceIngest?: { globalEvents: { n: number; bytes: number; at: number } | null } };
const state = () => (g.__solaceIngest ??= { globalEvents: null });
export function resetIngestStateForTests() {
  g.__solaceIngest = undefined;
  authFailures.clear();
  faultAt = null;
}

/** Test hook: make the ingest transaction fail at a named point, to prove it rolls back completely. */
let faultAt: string | null = null;
export function failIngestAtForTests(point: "after-events" | "after-runs" | "after-key-counters" | "before-commit" | null) {
  faultAt = point;
}
function faultPoint(point: string) {
  if (faultAt === point) throw new Error(`injected ingest fault at ${point}`);
}

/** Failed authentications per client, in a sliding window (per instance). */
const authFailures = new Map<string, number[]>();
function authFailuresExceeded(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (authFailures.get(key) ?? []).filter((t) => now - t < windowMs);
  authFailures.set(key, list);
  return list.length >= max;
}
function recordAuthFailure(key: string) {
  const list = authFailures.get(key) ?? [];
  list.push(Date.now());
  authFailures.set(key, list);
  if (authFailures.size > 10_000) for (const [k, v] of authFailures) if (!v.some((t) => Date.now() - t < 600_000)) authFailures.delete(k);
}

async function globalStored(): Promise<{ n: number; bytes: number }> {
  const s = state();
  if (s.globalEvents && Date.now() - s.globalEvents.at < 60_000) return s.globalEvents;
  const [r] = await (await db()).query<{ n: string | number; b: string | number | null }>("SELECT count(*) AS n, COALESCE(sum(bytes), 0) AS b FROM ingest_events");
  s.globalEvents = { n: Number(r.n), bytes: Number(r.b ?? 0), at: Date.now() };
  return s.globalEvents;
}

async function noteRejection(keyId: string, code: string) {
  await (await db()).query("UPDATE ingest_keys SET last_used_at = now(), last_rejection = $2 WHERE id = $1", [keyId, `${code} at ${new Date().toISOString()}`]);
}

const issueText = (e: { issues: { path: PropertyKey[]; message: string }[] }) => {
  const i = e.issues[0];
  return i ? `${i.path.length ? `${i.path.map(String).join(".")}: ` : ""}${i.message}` : "Invalid.";
};

interface Candidate {
  index: number;
  event: IngestEvent;
  payload: string;
  hash: string;
  bytes: number;
}

export async function handleIngest(req: Request): Promise<Response> {
  if (!ingestEnabled()) return fail("INGEST_DISABLED", "SDK ingestion is not enabled on this deployment.");
  const lim = ingestLimits();

  // Before any database work: a per-client limit on all requests, so invalid keys cost little.
  const client = clientKeyFrom(req);
  const scale = client === "shared" ? 10 : 1;
  const perClient = throttle(`ingest-client:${client}`, lim.clientRequestsPerMinute * scale, 60_000);
  if (!perClient.ok) return fail("RATE_LIMITED", "Too many requests from this client. Slow down.", perClient.retryAfterSeconds);

  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return fail("UNSUPPORTED_MEDIA_TYPE", "Send the batch as application/json.");
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > lim.maxBodyBytes) return fail("PAYLOAD_TOO_LARGE", `A request body may be at most ${lim.maxBodyBytes} bytes. Send smaller batches.`);

  // Failed authentications are limited per client; past the limit, keys are not even looked up.
  const failures = `ingest-authfail:${client}`;
  const failWindow = 600_000;
  if (authFailuresExceeded(failures, lim.authFailuresPer10Minutes * scale, failWindow))
    return fail("RATE_LIMITED", "Too many failed authentications from this client. Wait before retrying.", failWindow / 1000);
  const auth = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
  const principal = await authenticateKey(auth);
  if (!principal) {
    recordAuthFailure(failures);
    return fail("UNAUTHENTICATED", "Missing, invalid or revoked ingestion key, or its workspace no longer exists.");
  }
  const { keyId, workspaceId } = principal;
  if (!(await workspaceAdmitted(workspaceId)))
    return fail("INGEST_NOT_ENABLED", "SDK ingestion is not enabled for this workspace. Enable it on the workspace's SDK page.");

  const burst = throttle(`ingest:${keyId}`, lim.keyRequestsPerMinute, 60_000);
  if (!burst.ok) {
    await noteRejection(keyId, "RATE_LIMITED");
    return fail("RATE_LIMITED", "Too many requests with this key. Slow down.", burst.retryAfterSeconds);
  }

  const d = await db();
  // The workspace's daily quota comes first, so requests it refuses do not use up the service's
  // monthly budget: one workspace past its quota cannot pause ingestion for the others.
  const [{ requests: daily }] = await d.query<{ requests: number }>(
    "INSERT INTO ingest_usage (workspace_id, day, requests) VALUES ($1, $2, 1) ON CONFLICT (workspace_id, day) DO UPDATE SET requests = ingest_usage.requests + 1 RETURNING requests",
    [workspaceId, utcDay()],
  );
  if (Number(daily) > lim.workspaceDailyRequests) {
    await noteRejection(keyId, "QUOTA_EXCEEDED");
    return fail("QUOTA_EXCEEDED", `This workspace has used its ${lim.workspaceDailyRequests} ingest requests for today (UTC).`, secondsToNextDay());
  }

  const [{ requests: monthly }] = await d.query<{ requests: string | number }>(
    "INSERT INTO ingest_global_usage (month, requests) VALUES ($1, 1) ON CONFLICT (month) DO UPDATE SET requests = ingest_global_usage.requests + 1 RETURNING requests",
    [utcMonth()],
  );
  if (Number(monthly) > lim.globalMonthlyRequests) {
    await noteRejection(keyId, "INGEST_PAUSED");
    return fail("INGEST_PAUSED", "SDK ingestion is paused: the service's monthly capacity is used up.", Math.min(secondsToNextMonth(), 86_400));
  }
  const stored = await globalStored();
  if (stored.n >= lim.globalMaxEvents || stored.bytes >= lim.globalMaxBytes) {
    await noteRejection(keyId, "INGEST_PAUSED");
    return fail("INGEST_PAUSED", "SDK ingestion is paused: the service's storage capacity is used up.", 3_600);
  }

  const text = await req.text();
  if (Buffer.byteLength(text) > lim.maxBodyBytes) {
    await noteRejection(keyId, "PAYLOAD_TOO_LARGE");
    return fail("PAYLOAD_TOO_LARGE", `A request body may be at most ${lim.maxBodyBytes} bytes. Send smaller batches.`);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    await noteRejection(keyId, "INVALID_JSON");
    return fail("INVALID_JSON", "The body is not valid JSON.");
  }
  if (exceedsDepth(body, lim.maxDepth)) {
    await noteRejection(keyId, "INVALID_ENVELOPE");
    return fail("INVALID_ENVELOPE", `The body is nested more than ${lim.maxDepth} levels deep.`);
  }
  const env = envelopeSchema.safeParse(body);
  if (!env.success) {
    await noteRejection(keyId, "INVALID_ENVELOPE");
    return fail("INVALID_ENVELOPE", issueText(env.error));
  }
  const batch = env.data;
  if (batch.events.length > lim.maxEventsPerBatch) {
    await noteRejection(keyId, "TOO_MANY_EVENTS");
    return fail("TOO_MANY_EVENTS", `A batch may hold at most ${lim.maxEventsPerBatch} events.`);
  }


  // 1. Each event on its own: shape, size, timestamp.
  const now = Date.now();
  const rejected: Rejection[] = [];
  const reject = (index: number, eventId: string | null, code: RejectionCode, message: string) => rejected.push({ index, event_id: eventId, code, message });
  const valid: Candidate[] = [];
  let contentRemoved = 0;
  batch.events.forEach((raw, index) => {
    const rawId = raw && typeof raw === "object" && typeof (raw as { event_id?: unknown }).event_id === "string" ? ((raw as { event_id: string }).event_id.slice(0, 64)) : null;
    const size = Buffer.byteLength(JSON.stringify(raw));
    if (size > lim.maxEventBytes) return reject(index, rawId, "EVENT_TOO_LARGE", `An event may be at most ${lim.maxEventBytes} bytes serialised.`);
    const p = ingestEvent.safeParse(raw);
    if (!p.success) return reject(index, rawId, "INVALID_EVENT", issueText(p.error));
    const t = Date.parse(p.data.ts);
    if (t < now - lim.maxPastDays * 86_400_000 || t > now + lim.maxFutureHours * 3_600_000)
      return reject(index, p.data.event_id, "TIMESTAMP_OUT_OF_RANGE", `ts must be within the last ${lim.maxPastDays} days and at most ${lim.maxFutureHours} hours ahead of the server clock.`);
    // Undeclared content is removed and everything kept is redacted again, before hashing and storage.
    const clean = sanitizeEvent(p.data, batch.capture);
    contentRemoved += clean.removed;
    if (!clean.event) return reject(index, p.data.event_id, "CONTENT_NOT_DECLARED", "Message events need capture.messages declared in the envelope.");
    const payload = JSON.stringify(clean.event);
    valid.push({ index, event: clean.event, payload, hash: sha(payload), bytes: Buffer.byteLength(payload) });
  });

  // 2-6 in one transaction, serialised per workspace: the idempotency lookup, run state and quota
  // checks read what concurrent requests for the same workspace have committed, and the events, run
  // records, key counters and usage counters are written together or not at all.
  const sdk = `${batch.sdk.name}/${batch.sdk.version}`;
  let outcome: { stored: (Candidate & { late: boolean })[]; duplicates: number; endedNow: Set<string> };
  try {
    outcome = await d.transaction(async (tx) => {
      await lockFor(tx, `ingest:${workspaceId}`);
      let duplicates = 0;

      // 2. Idempotency: an event id already seen (in this batch or stored) is a duplicate if its content is identical, a conflict otherwise.
      const seen = new Map<string, string>();
      const fresh: Candidate[] = [];
      for (const c of valid) {
        const prior = seen.get(c.event.event_id);
        if (prior === undefined) {
          seen.set(c.event.event_id, c.hash);
          fresh.push(c);
        } else if (prior === c.hash) duplicates++;
        else reject(c.index, c.event.event_id, "EVENT_ID_CONFLICT", "This event_id was already used for an event with different content.");
      }
      const stored = fresh.length
        ? new Map((await tx.query<{ event_id: string; payload_hash: string }>("SELECT event_id, payload_hash FROM ingest_events WHERE workspace_id = $1 AND event_id = ANY($2::text[])", [workspaceId, fresh.map((c) => c.event.event_id)])).map((r) => [r.event_id, r.payload_hash]))
        : new Map<string, string>();
      const unseen: Candidate[] = [];
      for (const c of fresh) {
        const h = stored.get(c.event.event_id);
        if (h === undefined) unseen.push(c);
        else if (h === c.hash) duplicates++;
        else reject(c.index, c.event.event_id, "EVENT_ID_CONFLICT", "This event_id was already used for an event with different content.");
      }

      // 3. Run state and quotas, against committed totals (no concurrent writer for this workspace).
      const runIds = [...new Set(unseen.map((c) => c.event.run_id))];
      const runs = new Map(
        runIds.length
          ? (await tx.query<{ run_id: string; end_received_at: string | Date | null; events_count: number }>("SELECT run_id, end_received_at, events_count FROM ingest_runs WHERE workspace_id = $1 AND run_id = ANY($2::text[])", [workspaceId, runIds])).map((r) => [r.run_id, r])
          : [],
      );
      const [usage] = unseen.length
        ? await tx.query<{ n: string | number; b: string | number | null }>("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b FROM ingest_events WHERE workspace_id = $1", [workspaceId])
        : [{ n: 0, b: 0 }];
      let wsEvents = Number(usage.n), wsBytes = Number(usage.b ?? 0);
      const perRun = new Map<string, number>();
      const accepted: (Candidate & { late: boolean })[] = [];
      for (const c of unseen) {
        const run = runs.get(c.event.run_id);
        const endAt = run?.end_received_at ? new Date(run.end_received_at).getTime() : null;
        if (endAt !== null && now - endAt > lim.lateGraceHours * 3_600_000) {
          reject(c.index, c.event.event_id, "RUN_CLOSED", `This run ended more than ${lim.lateGraceHours} hours ago; late events are no longer accepted.`);
          continue;
        }
        const n = (run?.events_count ?? 0) + (perRun.get(c.event.run_id) ?? 0);
        if (n >= lim.maxEventsPerRun) {
          reject(c.index, c.event.event_id, "RUN_EVENT_LIMIT", `A run may hold at most ${lim.maxEventsPerRun} events.`);
          continue;
        }
        if (wsEvents >= lim.workspaceMaxEvents) {
          reject(c.index, c.event.event_id, "WORKSPACE_EVENT_QUOTA", `This workspace stores at most ${lim.workspaceMaxEvents} events (kept ${lim.retentionDays} days).`);
          continue;
        }
        if (wsBytes + c.bytes > lim.workspaceMaxBytes) {
          reject(c.index, c.event.event_id, "WORKSPACE_STORAGE_QUOTA", `This workspace stores at most ${lim.workspaceMaxBytes} bytes of events (kept ${lim.retentionDays} days).`);
          continue;
        }
        perRun.set(c.event.run_id, (perRun.get(c.event.run_id) ?? 0) + 1);
        wsEvents++;
        wsBytes += c.bytes;
        accepted.push({ ...c, late: endAt !== null });
      }

      // 4. Store. ON CONFLICT stays as a second line of defence; under the workspace lock it should never fire.
      const inserted = new Set<string>();
      if (accepted.length) {
        const params: unknown[] = [workspaceId];
        const rows = accepted.map((c) => {
          const e = c.event;
          params.push(e.event_id, e.run_id, e.seq, e.ts, e.type, c.payload, c.hash, c.bytes, c.late);
          const k = params.length - 9;
          return `($1, $${k + 1}, $${k + 2}, $${k + 3}, $${k + 4}, $${k + 5}, $${k + 6}::jsonb, $${k + 7}, $${k + 8}, $${k + 9})`;
        });
        const out = await tx.query<{ event_id: string }>(
          `INSERT INTO ingest_events (workspace_id, event_id, run_id, seq, ts, type, payload, payload_hash, bytes, late) VALUES ${rows.join(", ")} ON CONFLICT (workspace_id, event_id) DO NOTHING RETURNING event_id`,
          params,
        );
        for (const r of out) inserted.add(r.event_id);
      }
      const stored_ = accepted.filter((c) => inserted.has(c.event.event_id));
      duplicates += accepted.length - stored_.length;
      faultPoint("after-events");

      // 5. Runs: counters, first run.start, and the first run.end (set once; later ends are counted as conflicts).
      const endedNow = new Set<string>();
      for (const runId of new Set(stored_.map((c) => c.event.run_id))) {
        const evs = stored_.filter((c) => c.event.run_id === runId);
        const start = evs.map((c) => c.event).filter((e): e is Extract<IngestEvent, { type: "run.start" }> => e.type === "run.start").sort((a, b) => a.seq - b.seq)[0];
        const ts = evs.map((c) => c.event.ts).sort();
        await tx.query(
          `INSERT INTO ingest_runs (workspace_id, run_id, key_id, name, agent, model, tags, sdk, capture, start_event_id, events_count, bytes, max_seq, first_event_at, last_event_at, late_events, events_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12, $13, $14, $15, $16, 1)
           ON CONFLICT (workspace_id, run_id) DO UPDATE SET
             key_id = EXCLUDED.key_id,
             name = COALESCE(ingest_runs.name, EXCLUDED.name),
             agent = COALESCE(ingest_runs.agent, EXCLUDED.agent),
             model = COALESCE(ingest_runs.model, EXCLUDED.model),
             tags = COALESCE(ingest_runs.tags, EXCLUDED.tags),
             sdk = COALESCE(ingest_runs.sdk, EXCLUDED.sdk),
             capture = CASE WHEN ingest_runs.capture IS NULL THEN EXCLUDED.capture ELSE jsonb_build_object(
               'inputs', (ingest_runs.capture->>'inputs')::boolean OR (EXCLUDED.capture->>'inputs')::boolean,
               'outputs', (ingest_runs.capture->>'outputs')::boolean OR (EXCLUDED.capture->>'outputs')::boolean,
               'errors', (ingest_runs.capture->>'errors')::boolean OR (EXCLUDED.capture->>'errors')::boolean,
               'messages', (ingest_runs.capture->>'messages')::boolean OR (EXCLUDED.capture->>'messages')::boolean) END,
             start_event_id = COALESCE(ingest_runs.start_event_id, EXCLUDED.start_event_id),
             events_count = ingest_runs.events_count + EXCLUDED.events_count,
             bytes = ingest_runs.bytes + EXCLUDED.bytes,
             max_seq = GREATEST(ingest_runs.max_seq, EXCLUDED.max_seq),
             first_event_at = LEAST(ingest_runs.first_event_at, EXCLUDED.first_event_at),
             last_event_at = GREATEST(ingest_runs.last_event_at, EXCLUDED.last_event_at),
             late_events = ingest_runs.late_events + EXCLUDED.late_events,
             last_received_at = now(),
             events_version = ingest_runs.events_version + 1`,
          [
            workspaceId,
            runId,
            keyId,
            start?.name ?? null,
            start?.agent ?? null,
            start?.model ?? null,
            start?.tags ? JSON.stringify(start.tags) : null,
            sdk,
            JSON.stringify(batch.capture),
            start?.event_id ?? null,
            evs.length,
            evs.reduce((a, c) => a + c.bytes, 0),
            Math.max(...evs.map((c) => c.event.seq)),
            ts[0],
            ts[ts.length - 1],
            evs.filter((c) => c.late).length,
          ],
        );
        for (const c of evs) {
          const e = c.event;
          if (e.type !== "run.end") continue;
          const [won] = await tx.query(
            "UPDATE ingest_runs SET end_event_id = $3, end_status = $4, end_error = $5::jsonb, end_dropped = $6, ended_at = $7, end_received_at = now() WHERE workspace_id = $1 AND run_id = $2 AND end_event_id IS NULL RETURNING run_id",
            [workspaceId, runId, e.event_id, e.status, e.error ? JSON.stringify(e.error) : null, e.dropped ?? null, e.ts],
          );
          if (won) endedNow.add(runId);
          else await tx.query("UPDATE ingest_runs SET conflicting_ends = conflicting_ends + 1 WHERE workspace_id = $1 AND run_id = $2", [workspaceId, runId]);
        }
      }
      faultPoint("after-runs");

      // 6. Observability: per-key counters, the SDK's self-reported delivery health, daily usage.
      const lastRejection = rejected.length ? `${rejected[rejected.length - 1].code} at ${new Date().toISOString()}` : null;
      const delivery = batch.delivery
        ? JSON.stringify({ sdk, processId: batch.delivery.process_id, sentEvents: batch.delivery.sent_events ?? null, dropped: batch.delivery.dropped ?? {}, at: new Date().toISOString() })
        : null;
      await tx.query(
        "UPDATE ingest_keys SET last_used_at = now(), accepted_events = accepted_events + $2, duplicate_events = duplicate_events + $3, rejected_events = rejected_events + $4, last_rejection = COALESCE($5, last_rejection), last_delivery = COALESCE($6::jsonb, last_delivery) WHERE id = $1",
        [keyId, stored_.length, duplicates, rejected.length, lastRejection, delivery],
      );
      faultPoint("after-key-counters");
      await tx.query("UPDATE ingest_usage SET events_accepted = events_accepted + $3, events_rejected = events_rejected + $4, bytes = bytes + $5 WHERE workspace_id = $1 AND day = $2", [
        workspaceId,
        utcDay(),
        stored_.length,
        rejected.length,
        stored_.reduce((a, c) => a + c.bytes, 0),
      ]);
      faultPoint("before-commit");
      return { stored: stored_, duplicates, endedNow };
    });
  } catch (e) {
    // Nothing of this batch was written (the transaction rolled back), so a retry is safe and is not
    // counted as a duplicate. The request itself was counted towards the daily and monthly limits.
    logError("[ingest] write failed", e);
    return fail("INTERNAL", "The batch could not be stored. Nothing from it was kept; retry it.", 5);
  }
  const { stored: stored_, duplicates, endedNow } = outcome;
  const ge = state().globalEvents;
  if (ge) {
    ge.n += stored_.length;
    ge.bytes += stored_.reduce((t, c) => t + c.bytes, 0);
  }

  // 7. After the response: build investigations for ended runs, and housekeeping. Neither is needed for
  // the response, and neither is the only path to its result (see buildPendingRuns, retention.ts).
  if (stored_.length) {
    const touched = [...new Set(stored_.map((c) => c.event.run_id))];
    defer("ingest-build", () => buildDueRuns(workspaceId, touched, [...endedNow]));
  }
  defer("housekeeping", () => maybeRunHousekeeping());

  rejected.sort((a, b) => a.index - b.index);
  const result: IngestResult = { schema: INGEST_SCHEMA, accepted: stored_.length, duplicates, rejected, min_flush_interval_ms: lim.minFlushIntervalMs, ...(contentRemoved ? { content_removed: contentRemoved } : {}) };
  return json(result);
}
