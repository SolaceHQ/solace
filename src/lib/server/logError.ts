/**
 * Error logging that says what kind of failure happened, never what it was about.
 *
 * Errors used to be logged by class name only, which kept data out of the logs but left production
 * failures hard to diagnose. `describeError` adds machine-readable fields, each checked against a strict
 * pattern before it is logged, and nothing else:
 *  - `name`: the error class (`TypeError`, `DataSourceError`, node-postgres's `error`, ...). Class names
 *    are set in code, never from input; anything that does not match CLASS_NAME is logged as `Error`;
 *  - `code`: a Postgres SQLSTATE (`40P01` deadlock, `57014` timeout, `23505` unique violation, ...) or a
 *    Node / undici error code (`ECONNRESET`, `ERR_INVALID_URL`, `UND_ERR_CONNECT_TIMEOUT`, ...);
 *  - for database errors, the schema names involved (constraint, table, column, routine) and severity,
 *    each a plain identifier: they come from the schema, not from row values;
 *  - the same, one level down, for `cause`; the number of an AggregateError's errors.
 *
 * The error MESSAGE is never logged, not even sanitised: Postgres, V8 (JSON.parse), Node and libraries
 * put the input they reject in it (values, JSON fragments, hostnames, file paths), and pattern-based
 * scrubbing cannot reliably remove all of it. Neither are Postgres `detail`, `hint`, `where`, the query or
 * its parameters, or any other property. It never throws.
 */
export interface ErrorSummary {
  name: string;
  code?: string;
  severity?: string;
  constraint?: string;
  table?: string;
  column?: string;
  routine?: string;
  errors?: number;
  cause?: ErrorSummary;
}

/**
 * A class name: PascalCase ending in Error or Exception (TypeError, DataSourceError, AbortError), the
 * names this codebase gives classes that do not (lib/ingest/admission.ts, lib/db/index.ts), or
 * node-postgres's `error`. A password or hostname cannot pass for one.
 */
const CLASS_NAME = /^(?:[A-Z][A-Za-z0-9]{0,55}(?:Error|Exception)|AdmissionRefused|DatabaseNotConfigured|error)$/;
/**
 * A Postgres SQLSTATE (one of Postgres's error classes, then three characters), or a Node (E..., ERR_...)
 * or undici (UND_ERR_...) error code.
 */
const CODE =
  /^(?:(?:0[0-3]|0[89ABFLPZ]|2[0-8BDF]|3[489BDF]|4[024]|5[3-8]|72|F0|HV|P0|XX)[0-9A-Z]{3}|E[A-Z0-9]{2,30}|ERR_[A-Z0-9_]{2,60}|UND_ERR_[A-Z0-9_]{2,40})$/;
/** A database identifier as Postgres reports it for a constraint, table, column or routine. */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const SEVERITY = /^(?:ERROR|FATAL|PANIC|WARNING|NOTICE|DEBUG|INFO|LOG)$/;

const pick = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);

export function describeError(e: unknown, depth = 0): ErrorSummary {
  try {
    if (!(e instanceof Error)) return { name: e === null ? "null" : typeof e };
    const x = e as Error & Record<string, unknown>;
    const out: ErrorSummary = { name: pick(x.name, CLASS_NAME) ?? "Error" };
    const code = pick(x.code, CODE);
    if (code) out.code = code;
    const severity = pick(x.severity, SEVERITY);
    if (severity) out.severity = severity;
    for (const k of ["constraint", "table", "column", "routine"] as const) {
      const v = pick(x[k], IDENT);
      if (v) out[k] = v;
    }
    if (Array.isArray(x.errors)) out.errors = x.errors.length;
    if (x.cause !== undefined && depth < 1) out.cause = describeError(x.cause, depth + 1);
    return out;
  } catch {
    return { name: "unreadable error" };
  }
}

/**
 * Log a failure as `<prefix> {json}`. The prefix stays as it was (`[housekeeping] failed`), so existing
 * log searches and alerts keep matching; the JSON is the validated summary above.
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
