import { redact } from "@/lib/ingest/redact";

/**
 * Error logging that says what went wrong without logging what the error was about.
 *
 * Errors used to be logged by class name only (`[housekeeping] failed error`), which kept data out of
 * the logs but left production failures impossible to diagnose. `describeError` keeps what identifies a
 * failure and nothing that could carry user data or secrets:
 *  - the class name, and a machine code: a Postgres SQLSTATE (`40P01` deadlock, `57014` timeout, ...)
 *    or a Node system code (`ECONNRESET`, `ETIMEDOUT`, ...);
 *  - for database errors, the schema names involved (constraint, table, column, routine, severity),
 *    each checked to be a plain identifier. Never `detail`, `hint`, `where`, the query or its
 *    parameters: Postgres puts row values there;
 *  - the message (its first 2,000 characters), sanitised: secret formats redacted (lib/ingest/redact.ts), quoted text removed
 *    (Postgres and JSON.parse quote the input they reject there), URLs, email and IP addresses and long
 *    token-like strings masked, control characters removed, at most 300 characters;
 *  - the same, one level down, for `cause`; the count of an AggregateError's errors.
 * Request bodies, ingestion payloads, keys and tokens are never passed to it, and it never throws.
 */
export interface ErrorSummary {
  name: string;
  code?: string;
  message?: string;
  severity?: string;
  constraint?: string;
  table?: string;
  column?: string;
  routine?: string;
  errors?: number;
  cause?: ErrorSummary;
}

const MAX_MESSAGE = 300;
const IDENT = /^[A-Za-z_][A-Za-z0-9_.$-]{0,62}$/;
/** SQLSTATE (5 characters) or a Node/library error code such as ECONNRESET or ERR_INVALID_URL. */
const CODE = /^(?:[0-9A-Z]{5}|[A-Z][A-Z0-9_]{1,47})$/;
const SEVERITY = /^(?:ERROR|FATAL|PANIC|WARNING|NOTICE|DEBUG|INFO|LOG)$/;

/** Longest message prefix examined; the result is at most MAX_MESSAGE characters anyway. */
const MAX_INPUT = 2_000;

/**
 * A message with anything that could be data or a secret removed. Linear time: every expression is
 * anchored or has bounded quantifiers (an unbounded leading part such as `[^\s@]+@` would be retried from
 * every position of a long run: quadratic, the same flaw as the old redaction expressions).
 */
export function sanitizeErrorMessage(message: string): string {
  let text = message;
  if (text.length > MAX_INPUT) {
    // Cut at the last whitespace so no half of a secret survives a cut too short for the patterns below.
    text = text.slice(0, MAX_INPUT);
    const space = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"), text.lastIndexOf("\t"));
    text = space > 0 ? `${text.slice(0, space)} …` : "…";
  }
  return redact(text)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/`[^`]*`/g, "`…`")
    .replace(/\b[a-z][a-z0-9+.-]{0,31}:\/\/\S+/gi, "[url]")
    .replace(/[^\s@]{1,64}@[^\s@]{1,255}/g, "[email]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[ip]")
    .replace(/\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\b/gi, (m) => (m.replace(/:/g, "").length >= 4 ? "[ip]" : m))
    .replace(/[A-Za-z0-9_+/=-]{20,}/g, "[…]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MESSAGE);
}

const pick = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);

export function describeError(e: unknown, depth = 0): ErrorSummary {
  try {
    if (!(e instanceof Error)) return { name: e === null ? "null" : typeof e };
    const x = e as Error & Record<string, unknown>;
    const out: ErrorSummary = { name: pick(x.name, IDENT) ?? "Error" };
    const code = pick(x.code, CODE);
    if (code) out.code = code;
    const message = typeof x.message === "string" ? sanitizeErrorMessage(x.message) : "";
    if (message) out.message = message;
    for (const k of ["constraint", "table", "column", "routine"] as const) {
      const v = pick(x[k], IDENT);
      if (v) out[k] = v;
    }
    const severity = pick(x.severity, SEVERITY);
    if (severity) out.severity = severity;
    if (Array.isArray(x.errors)) out.errors = x.errors.length;
    if (x.cause !== undefined && depth < 1) out.cause = describeError(x.cause, depth + 1);
    return out;
  } catch {
    return { name: "unreadable error" };
  }
}

/**
 * Log a failure as `<prefix> {json}`. The prefix stays as it was (`[housekeeping] failed`), so existing
 * log searches and alerts keep matching; the JSON is the sanitised summary.
 */
export function logError(prefix: string, e: unknown, level: "error" | "warn" = "error"): void {
  let summary: string;
  try {
    summary = JSON.stringify(describeError(e));
  } catch {
    summary = '{"name":"unreadable error"}';
  }
  (level === "warn" ? console.warn : console.error)(prefix, summary);
}
