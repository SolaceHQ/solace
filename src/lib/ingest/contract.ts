/**
 * solace.ingest.v1: the one input contract for SDK ingestion (POST /api/v1/ingest).
 *
 * This module is the single source of truth. The API validates with it, the SDK adapter reads the
 * shapes it defines, docs/ingestion.md describes it, docs/ingest/solace.ingest.v1.schema.json is
 * generated from it (a test fails if the committed file drifts), and the Python SDK's tests validate
 * what the SDK sends against that JSON Schema.
 *
 * Versioning: the envelope and the event shapes are versioned together by `schema`. Optional fields
 * may be added within v1 (unknown fields are ignored, never an error); anything else is v2.
 *
 * Content: fields marked CONTENT carry text from the agent's work (inputs, outputs, messages, error
 * messages, call targets). SDKs send them only when the developer enables content capture, and redact
 * them first. Every other field is structural (names, kinds, timings, statuses, error types and codes).
 *
 * Pure: no I/O. Limits live in limits.ts (provisional, configurable).
 */
import { z } from "zod";

export const INGEST_SCHEMA = "solace.ingest.v1";

/** Event, run and span ids: what the SDK generates (UUIDs, hex) plus common separators. */
export const ID = /^[A-Za-z0-9_.:-]+$/;
const id = (max: number, min = 1) => z.string().min(min).max(max).regex(ID, "Use letters, digits and _ . : - only.");

/** RFC 3339 timestamp with an explicit offset (Z or ±hh:mm), up to microsecond precision. */
export const timestamp = z.iso.datetime({ offset: true, precision: undefined });

/** Content fields are capped here; SDKs shorten (and mark) longer text before sending. */
export const MAX_CONTENT_CHARS = 8_000;
const content = (max = MAX_CONTENT_CHARS) => z.string().max(max);

export const errorInfo = z.object({
  /** Error class, e.g. "PermissionError" or "TimeoutError". Structural. */
  type: z.string().min(1).max(100).optional(),
  /** Machine-readable code, e.g. "EACCES" or "HTTP_503". Structural. */
  code: z.string().min(1).max(100).optional(),
  /** CONTENT: the error message (often contains data). Sent only when errors are captured. */
  message: content(2_000).optional(),
});
export type ErrorInfo = z.infer<typeof errorInfo>;

const base = {
  /** Unique per workspace; the idempotency key. SDKs use a random UUID (hex). */
  event_id: id(64, 8),
  /** The run this event belongs to. Chosen by the SDK (random UUID by default). */
  run_id: id(128),
  /** Per-run sequence number assigned by the SDK in emission order, from 0. Gaps are reported. */
  seq: z.number().int().min(0).max(1_000_000),
  /** When it happened, by the agent host's clock. */
  ts: timestamp,
};

export const TOOL_KINDS = ["function", "shell", "http", "file", "llm", "other"] as const;

export const runStart = z.object({
  ...base,
  type: z.literal("run.start"),
  /** Human name of the run, e.g. "fix failing tests". Structural, chosen by the developer. */
  name: z.string().min(1).max(200),
  /** Name of the agent or service, used to group runs. */
  agent: z.string().min(1).max(100).optional(),
  model: z.string().min(1).max(100).optional(),
  /** Small structural labels (environment, version). Not for content. */
  tags: z.record(z.string().regex(/^[a-z0-9_.-]{1,40}$/, "Tag names: lowercase letters, digits and _ . - (at most 40)."), z.string().max(200)).optional(),
});

export const runEnd = z.object({
  ...base,
  type: z.literal("run.end"),
  status: z.enum(["succeeded", "failed", "cancelled"]),
  error: errorInfo.optional(),
  /** Events of this run the SDK dropped before delivery (queue full, retries exhausted, ...), as known when the run ended. */
  dropped: z.number().int().min(0).max(1_000_000).optional(),
});

export const toolStart = z.object({
  ...base,
  type: z.literal("tool.start"),
  /** Links the start to its end. Unique within the run. */
  span_id: id(128),
  tool: z.string().min(1).max(100),
  kind: z.enum(TOOL_KINDS).optional(),
  /** CONTENT: what the call acts on (a command, a path, a URL). Sent only when inputs are captured. */
  target: content(1_000).optional(),
  /** CONTENT: the call's arguments. Sent only when inputs are captured. */
  input: content().optional(),
  /**
   * Structural: a keyed hash of target and input that is equal for identical calls within one run and
   * reveals nothing about them (HMAC-SHA-256 with a per-run random key, 32 hex characters). Lets Solace
   * recognise repeated calls when content is not captured.
   */
  fingerprint: z.string().regex(/^[0-9a-f]{32}$/, "32 lowercase hex characters.").optional(),
});

export const toolEnd = z.object({
  ...base,
  type: z.literal("tool.end"),
  span_id: id(128),
  status: z.enum(["succeeded", "failed", "rejected"]),
  error: errorInfo.optional(),
  /** Process exit code, for shell calls. */
  exit_code: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  timed_out: z.boolean().optional(),
  /** For status "rejected": who blocked the call. */
  rejected_by: z.enum(["user", "policy"]).optional(),
  /** CONTENT: the call's result. Sent only when outputs are captured. */
  output: content().optional(),
});

export const message = z.object({
  ...base,
  type: z.literal("message"),
  role: z.enum(["user", "assistant", "system", "tool"]),
  /** CONTENT. Message events are sent only when messages are captured. */
  text: content().min(1),
});

export const runError = z.object({
  ...base,
  type: z.literal("error"),
  error: errorInfo,
  /** true when this error ended the run (as opposed to one the agent handled). */
  fatal: z.boolean().optional(),
});

export const ingestEvent = z.discriminatedUnion("type", [runStart, runEnd, toolStart, toolEnd, message, runError]);
export type IngestEvent = z.infer<typeof ingestEvent>;
export type EventType = IngestEvent["type"];
export const EVENT_TYPES: EventType[] = ["run.start", "run.end", "tool.start", "tool.end", "message", "error"];

const counter = z.number().int().min(0).max(1_000_000_000);
export const DROP_REASONS = ["queue_full", "retries_exhausted", "rejected", "oversize", "auth", "disabled", "quota", "shutdown"] as const;

export const envelope = z.object({
  schema: z.literal(INGEST_SCHEMA, { error: `Unsupported schema: send "${INGEST_SCHEMA}".` }),
  sdk: z.object({ name: z.string().min(1).max(64), version: z.string().min(1).max(32) }),
  sent_at: timestamp,
  /** What this SDK process captures. Stored with each run and stated in its report. */
  capture: z.object({ inputs: z.boolean(), outputs: z.boolean(), errors: z.boolean(), messages: z.boolean() }),
  /** Delivery health of the sending process (cumulative since it started). */
  delivery: z
    .object({
      /** Random id of the SDK process instance, so counters from different processes are not mixed. */
      process_id: id(64, 8),
      sent_events: counter.optional(),
      dropped: z.partialRecord(z.enum(DROP_REASONS), counter).optional(),
    })
    .optional(),
  /** Validated one by one: an invalid event is rejected on its own and the rest are still stored. */
  events: z.array(z.unknown()).min(1),
});
export type Envelope = z.infer<typeof envelope>;
export type Capture = Envelope["capture"];

/** Per-event rejection codes in a 200 response. None of them is worth retrying unchanged. */
export const REJECTION_CODES = [
  "INVALID_EVENT",
  "EVENT_TOO_LARGE",
  "TIMESTAMP_OUT_OF_RANGE",
  "EVENT_ID_CONFLICT",
  "RUN_CLOSED",
  "RUN_EVENT_LIMIT",
  "WORKSPACE_EVENT_QUOTA",
  "WORKSPACE_STORAGE_QUOTA",
  "CONTENT_NOT_DECLARED",
] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];

export interface Rejection {
  /** Position of the event in the request's `events` array. */
  index: number;
  event_id: string | null;
  code: RejectionCode;
  message: string;
}

/** Body of a 200 response. */
export interface IngestResult {
  schema: typeof INGEST_SCHEMA;
  /** Newly stored events. */
  accepted: number;
  /** Events already stored with identical content (safe retries): not stored again, not errors. */
  duplicates: number;
  rejected: Rejection[];
  /** The SDK should not send more often than this. */
  min_flush_interval_ms: number;
  /**
   * Content fields the server removed because the envelope's `capture` did not declare them (present
   * only when non-zero). A correct SDK never sends undeclared content, so this signals a client bug.
   */
  content_removed?: number;
}

/** Request-level error codes (non-200), in the same shape as the rest of the API: { error: { code, message, retryAfterSeconds? } }. */
export const REQUEST_ERRORS = {
  INGEST_DISABLED: { status: 404, retry: false },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, retry: false },
  PAYLOAD_TOO_LARGE: { status: 413, retry: false },
  UNAUTHENTICATED: { status: 401, retry: false },
  INGEST_NOT_ENABLED: { status: 403, retry: false },
  INVALID_JSON: { status: 400, retry: false },
  INVALID_ENVELOPE: { status: 400, retry: false },
  TOO_MANY_EVENTS: { status: 400, retry: false },
  RATE_LIMITED: { status: 429, retry: true },
  QUOTA_EXCEEDED: { status: 429, retry: true },
  INGEST_PAUSED: { status: 503, retry: true },
  INTERNAL: { status: 500, retry: true },
} as const;
export type RequestErrorCode = keyof typeof REQUEST_ERRORS;

/** JSON Schema of the contract (envelope with fully typed events), for SDKs and their tests. */
export function ingestJsonSchema(): Record<string, unknown> {
  const typed = envelope.extend({ events: z.array(ingestEvent).min(1) });
  return { $id: `https://www.solace.fast/schemas/${INGEST_SCHEMA}.json`, title: INGEST_SCHEMA, ...z.toJSONSchema(typed, { io: "input" }) };
}
