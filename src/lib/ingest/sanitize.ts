import { MAX_CONTENT_CHARS, type Capture, type ErrorInfo, type IngestEvent } from "./contract";
import { redact } from "./redact";

/**
 * Server-side enforcement of an envelope's capture declaration, and a second redaction pass.
 *
 * The server cannot verify what a client did, so it does not trust it:
 *  - content fields the envelope did not declare as captured are removed before storage
 *    (tool targets and inputs unless `inputs`, outputs unless `outputs`, error messages unless
 *    `errors`); a message event without `messages` declared is refused (CONTENT_NOT_DECLARED);
 *  - every content field that is kept, and every name, passes through the same redaction patterns as
 *    the Python SDK (redact.ts).
 * So a report that says content capture was off really holds no content, whatever a client sent.
 */
export interface Sanitized {
  /** null: the event must be refused (a message whose content was not declared). */
  event: IngestEvent | null;
  /** Content fields removed because the envelope did not declare them. */
  removed: number;
}

const cap = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const red = (s: string, max: number) => cap(redact(s), max);

function errorInfo(e: ErrorInfo, keepMessage: boolean, count: () => void): ErrorInfo {
  const { message, ...rest } = e;
  if (message === undefined) return rest;
  if (!keepMessage) {
    count();
    return rest;
  }
  return { ...rest, message: red(message, 2_000) };
}

export function sanitizeEvent(e: IngestEvent, capture: Capture): Sanitized {
  let removed = 0;
  const count = () => void removed++;
  switch (e.type) {
    case "run.start": {
      const tags = e.tags ? Object.fromEntries(Object.entries(e.tags).map(([k, v]) => [k, red(v, 200)])) : undefined;
      return {
        event: { ...e, name: red(e.name, 200) || "unnamed", ...(e.agent !== undefined ? { agent: red(e.agent, 100) } : {}), ...(e.model !== undefined ? { model: red(e.model, 100) } : {}), ...(tags ? { tags } : {}) },
        removed,
      };
    }
    case "run.end":
      return { event: e.error ? { ...e, error: errorInfo(e.error, capture.errors, count) } : e, removed };
    case "error":
      return { event: { ...e, error: errorInfo(e.error, capture.errors, count) }, removed };
    case "tool.start": {
      const { target, input, ...rest } = e;
      const out: IngestEvent = { ...rest, tool: red(e.tool, 100) || "unnamed" };
      for (const [k, v, max] of [["target", target, 1_000], ["input", input, MAX_CONTENT_CHARS]] as const) {
        if (v === undefined) continue;
        if (capture.inputs) Object.assign(out, { [k]: red(v, max) });
        else removed++;
      }
      return { event: out, removed };
    }
    case "tool.end": {
      const { output, error, ...rest } = e;
      const out: IngestEvent = { ...rest };
      if (output !== undefined) {
        if (capture.outputs) out.output = red(output, MAX_CONTENT_CHARS);
        else removed++;
      }
      if (error) out.error = errorInfo(error, capture.errors, count);
      return { event: out, removed };
    }
    case "message":
      if (!capture.messages) return { event: null, removed: 1 };
      return { event: { ...e, text: red(e.text, MAX_CONTENT_CHARS) || REDACTED_EMPTY }, removed };
  }
}
const REDACTED_EMPTY = "[REDACTED]";

/** Depth of a parsed JSON value, iteratively (a recursive walk could overflow the stack). Stops once `limit` is exceeded. */
export function exceedsDepth(value: unknown, limit: number): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (v === null || typeof v !== "object") continue;
    if (d + 1 > limit) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) if (child !== null && typeof child === "object") stack.push([child, d + 1]);
  }
  return false;
}
