/**
 * Execution-record import: a file's text -> its detected format and one NormalizedRun per execution.
 * Pure. Nothing in the file is executed or fetched; the raw file is not kept (only the report built
 * from it is stored).
 *
 * Formats (detected from the content, never from the file name):
 *  - OpenTelemetry OTLP/JSON traces (Collector file exporter, or one export request per line);
 *  - OpenAI Agents SDK trace exports (spans with `span_data`);
 *  - OpenHands conversation events (an array of events, `{ items }` from the events API, or
 *    `{ conversation, events }`).
 */
import type { NormalizedRun } from "./normalized";
import { isOtlp, normalizeOtlp } from "./adapters/otel";
import { isOpenAIAgentsExport, normalizeOpenAIAgents } from "./adapters/openaiAgents";
import { normalizeOpenHands, OPENHANDS_PROFILE } from "./adapters/openhands";
import { safeText } from "./adapters/spans";
import { redact } from "../ingest/redact";

export type ImportFormat = "opentelemetry" | "openai-agents" | "openhands";
export const IMPORT_FORMAT_LABEL: Record<ImportFormat, string> = {
  opentelemetry: "OpenTelemetry trace (OTLP/JSON)",
  "openai-agents": "OpenAI Agents SDK trace export",
  openhands: "OpenHands conversation events",
};

/** Vercel rejects function request bodies over 4.5 MB, so uploads stay under it with room for the form encoding. */
export const IMPORT_MAX_BYTES = 4_000_000;
export const IMPORT_MAX_SPANS = 20_000;
export const IMPORT_MAX_RUNS = 10;

export class ImportError extends Error {}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

function parseDocs(text: string): unknown[] {
  const t = text.trim();
  if (!t) throw new ImportError("The file is empty.");
  try {
    return [JSON.parse(t)];
  } catch {
    // JSON Lines: one document per line.
    const docs: unknown[] = [];
    for (const [i, line] of t.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try {
        docs.push(JSON.parse(line));
      } catch {
        throw new ImportError(`The file is neither JSON nor JSON Lines (line ${i + 1} does not parse).`);
      }
    }
    return docs;
  }
}

const OPENHANDS_KINDS = /^(ActionEvent|ObservationEvent|MessageEvent|AgentErrorEvent|ConversationErrorEvent|SystemPromptEvent|UserRejectObservation|ConversationStateUpdateEvent)$/;

function openHandsEvents(docs: unknown[]): { events: unknown[]; conversation: Obj | null } | null {
  const d = docs.length === 1 ? docs[0] : docs;
  const o = obj(d);
  const events = Array.isArray(d) ? d : Array.isArray(o.events) ? o.events : Array.isArray(o.items) ? o.items : null;
  if (!events || !events.some((e) => OPENHANDS_KINDS.test(String(obj(e).kind ?? "")))) return null;
  return { events, conversation: o.conversation ? obj(o.conversation) : null };
}

/** Every text field of an imported run, redacted (pattern-based) before anything is stored. */
function redactRun(run: NormalizedRun): NormalizedRun {
  const r = (v: string | null) => (v === null ? null : redact(v));
  return {
    ...run,
    steps: run.steps.map((s) => ({ ...s, label: redact(s.label), target: r(s.target), input: r(s.input), output: r(s.output), failure: r(s.failure) })),
    notes: run.notes.map((n) => ({ ...n, text: redact(n.text) })),
  };
}

export function importExecutionFile(fileName: string, text: string, fetchedAt: string): { format: ImportFormat; runs: NormalizedRun[] } {
  if (text.length > IMPORT_MAX_BYTES) throw new ImportError(`The file is larger than ${IMPORT_MAX_BYTES / 1_000_000} MB.`);
  const docs = parseDocs(text);
  const name = safeText(fileName, 120) ?? "uploaded file";
  let format: ImportFormat;
  let runs: NormalizedRun[];
  if (docs.some(isOtlp)) {
    format = "opentelemetry";
    runs = normalizeOtlp(docs.filter(isOtlp), { fetchedAt, fileName: name, maxSpans: IMPORT_MAX_SPANS });
  } else if (isOpenAIAgentsExport(docs)) {
    format = "openai-agents";
    runs = normalizeOpenAIAgents(docs, { fetchedAt, fileName: name, maxSpans: IMPORT_MAX_SPANS });
  } else {
    const oh = openHandsEvents(docs);
    if (!oh) throw new ImportError("Solace did not recognise this file's format. Supported: OpenTelemetry OTLP/JSON traces, OpenAI Agents SDK trace exports and OpenHands conversation events.");
    format = "openhands";
    const c = oh.conversation;
    const s = (k: string) => (typeof c?.[k] === "string" ? (c[k] as string) : null);
    const run = normalizeOpenHands(
      { id: s("id") ?? name, title: safeText(s("title"), 200), executionStatus: s("execution_status"), model: s("llm_model"), repository: s("selected_repository"), createdAt: s("created_at"), updatedAt: s("updated_at") },
      oh.events.slice(0, IMPORT_MAX_SPANS),
      { truncated: oh.events.length > IMPORT_MAX_SPANS, fetchedAt },
    );
    run.limitations.unshift(`Imported from a file (${name}), not read from OpenHands: Solace cannot confirm the events are complete or unaltered.`);
    if (!c) run.limitations.push("The file has no conversation record, so the conversation's final status is unknown.");
    // Without a recorded status, an imported conversation is not known to have ended.
    runs = [{ ...run, profile: { ...OPENHANDS_PROFILE, hasEnded: (st) => st !== null } }];
  }
  if (!runs.length) throw new ImportError("The file was recognised but holds no executions (no spans or events).");
  return { format, runs: runs.slice(0, IMPORT_MAX_RUNS).map(redactRun) };
}
