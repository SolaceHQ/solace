/**
 * OpenTelemetry adapter: an OTLP/JSON trace export -> one NormalizedRun per trace. Pure and deterministic.
 *
 * Reads the OTLP/JSON encoding (the OpenTelemetry Collector's file exporter, or one
 * ExportTraceServiceRequest per line). What a span is comes from the instrumentation's own attributes:
 *  - OpenInference (LangChain, LangGraph, LlamaIndex, CrewAI, OpenAI Agents, ... instrumentors):
 *    `openinference.span.kind` TOOL / AGENT / LLM / RETRIEVER / GUARDRAIL;
 *  - OpenTelemetry GenAI semantic conventions: `gen_ai.operation.name` execute_tool / invoke_agent /
 *    create_agent / chat / text_completion / generate_content.
 * Spans with neither (framework internals, graph nodes, chains) are counted, not interpreted. A span
 * failed when its status code is ERROR; the error text is the status message or the exception event.
 */
import type { NormalizedRun } from "../normalized";
import { spanTree, safeText, TRACE_PROFILE, type Span } from "./spans";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

/** An OTLP AnyValue as a plain value. */
/** Attribute values nest (arrays, key-value lists); deeper than this is not read (hostile files). */
const MAX_VALUE_DEPTH = 16;
function anyValue(v: unknown, depth = 0): unknown {
  if (depth > MAX_VALUE_DEPTH) return "[nested value not read]";
  const o = obj(v);
  if ("stringValue" in o) return o.stringValue;
  if ("boolValue" in o) return o.boolValue;
  if ("intValue" in o) return Number(o.intValue);
  if ("doubleValue" in o) return Number(o.doubleValue);
  if ("arrayValue" in o) return arr(obj(o.arrayValue).values).slice(0, 1000).map((x) => anyValue(x, depth + 1));
  if ("kvlistValue" in o) return attrs(obj(o.kvlistValue).values, depth + 1);
  return null;
}
function attrs(list: unknown, depth = 0): Obj {
  // No prototype: keys come from the file ("__proto__", "constructor" are ordinary keys here).
  const out: Obj = Object.create(null);
  for (const kv of arr(list)) {
    const k = str(obj(kv).key);
    if (k) out[k] = anyValue(obj(kv).value, depth);
  }
  return out;
}
const asText = (v: unknown) => (v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v));
function nanos(v: unknown): bigint | null {
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && /^\d{1,25}$/.test(v)) return BigInt(v);
  return null;
}
const statusIsError = (s: Obj) => s.code === 2 || s.code === "STATUS_CODE_ERROR" || s.code === "ERROR";

const MODEL_OPS = new Set(["chat", "text_completion", "generate_content"]);
const AGENT_OPS = new Set(["invoke_agent", "create_agent"]);

function roleOf(name: string, a: Obj): Span["role"] {
  const oi = typeof a["openinference.span.kind"] === "string" ? (a["openinference.span.kind"] as string).toUpperCase() : null;
  const op = str(a["gen_ai.operation.name"]);
  if (oi === "TOOL" && /^handoff to /i.test(name)) return "handoff";
  if (oi === "TOOL" || oi === "RETRIEVER" || op === "execute_tool") return "tool";
  if (oi === "AGENT" || (op && AGENT_OPS.has(op))) return "agent";
  if (oi === "LLM" || (op && MODEL_OPS.has(op))) return "model";
  if (oi === "GUARDRAIL") return "guardrail";
  return "other";
}

export interface OtlpParse {
  /** Spans grouped by trace id, in first-seen order. */
  traces: Map<string, { spans: Span[]; service: string | null; scopes: Set<string> }>;
  spanCount: number;
  truncated: boolean;
}

/** Is this parsed JSON an OTLP/JSON trace export? */
export const isOtlp = (doc: unknown) => Array.isArray(obj(doc).resourceSpans);

export function parseOtlp(docs: unknown[], maxSpans: number): OtlpParse {
  const traces: OtlpParse["traces"] = new Map();
  let spanCount = 0;
  let truncated = false;
  for (const doc of docs) {
    for (const rs of arr(obj(doc).resourceSpans)) {
      const service = str(attrs(obj(obj(rs).resource).attributes)["service.name"]);
      for (const ss of arr(obj(rs).scopeSpans ?? obj(rs).instrumentationLibrarySpans)) {
        const scope = str(obj(obj(ss).scope ?? obj(ss).instrumentationLibrary).name) ?? "unknown";
        for (const raw of arr(obj(ss).spans)) {
          if (spanCount >= maxSpans) {
            truncated = true;
            continue;
          }
          const s = obj(raw);
          const id = str(s.spanId);
          const traceId = str(s.traceId);
          if (!id || !traceId) continue;
          spanCount++;
          const a = attrs(s.attributes);
          const name = str(s.name) ?? "span";
          const role = roleOf(name, a);
          const status = obj(s.status);
          const exception = arr(s.events).map(obj).find((e) => e.name === "exception");
          const ex = exception ? attrs(exception.attributes) : {};
          const exText = [str(ex["exception.type"]), str(ex["exception.message"])].filter(Boolean).join(": ");
          const error = statusIsError(status) ? (exText || str(status.message) || "error (no message recorded)") : null;
          const subject =
            role === "tool" ? (str(a["tool.name"]) ?? str(a["gen_ai.tool.name"]) ?? name)
            : role === "model" ? (str(a["llm.model_name"]) ?? str(a["gen_ai.response.model"]) ?? str(a["gen_ai.request.model"]))
            : role === "agent" ? (str(a["agent.name"]) ?? str(a["gen_ai.agent.name"]) ?? str(a["graph.node.id"]) ?? name)
            : role === "handoff" ? name.replace(/^handoff to /i, "")
            : name;
          const span: Span = {
            id,
            traceId,
            parentId: str(s.parentSpanId),
            name,
            startNs: nanos(s.startTimeUnixNano),
            endNs: nanos(s.endTimeUnixNano),
            role,
            subject,
            input: asText(a["input.value"] ?? a["gen_ai.tool.call.arguments"] ?? null),
            output: asText(a["output.value"] ?? a["gen_ai.tool.call.result"] ?? null),
            error,
            ...(role === "handoff" ? { to: subject } : {}),
          };
          const t = traces.get(traceId) ?? { spans: [], service, scopes: new Set<string>() };
          t.spans.push(span);
          t.scopes.add(scope);
          traces.set(traceId, t);
        }
      }
    }
  }
  return { traces, spanCount, truncated };
}

/** One NormalizedRun per trace in the export. */
export function normalizeOtlp(docs: unknown[], opts: { fetchedAt: string; fileName: string; maxSpans: number }): NormalizedRun[] {
  const parsed = parseOtlp(docs, opts.maxSpans);
  const runs: NormalizedRun[] = [];
  for (const [traceId, t] of parsed.traces) {
    const tree = spanTree(t.spans, { modelCalls: false });
    const times = t.spans.flatMap((s) => [s.startNs, s.endNs]).filter((x): x is bigint => x !== null).sort((a, b) => (a < b ? -1 : 1));
    const iso = (n: bigint | undefined) => (n === undefined ? null : new Date(Number(n / 1_000_000n)).toISOString());
    const executionStatus = tree.root ? (tree.root.error ? "failed" : "completed") : null;
    const models = [...new Set(t.spans.filter((s) => s.role === "model" && s.subject).map((s) => s.subject!))];
    const withInput = tree.steps.filter((s) => s.input !== null).length;
    const toolSteps = tree.steps.length;
    const limitations = [
      `Built only from the ${t.spans.length.toLocaleString("en-US")} spans of this trace in the imported file (${opts.fileName}). Work that was not instrumented produced no span and is not visible.`,
      "What each span is comes from its OpenInference or OpenTelemetry GenAI attributes. " +
        (tree.other ? `${tree.other.toLocaleString("en-US")} span${tree.other === 1 ? "" : "s"} had neither a tool, model, agent, handoff nor guardrail kind (framework internals such as chains and graph nodes) and are not shown as steps.` : "Every span had a recognised kind."),
      t.spans.some((s) => s.role === "model")
        ? `Model calls are not shown as steps (${tree.modelCalls.toLocaleString("en-US")} succeeded); a failed model call is shown as an error. Prompts and completions are not kept.`
        : "The trace has no model-call spans (this instrumentation does not record them), so model errors and model latency are not visible.",
      "Timestamps come from the instrumented process's clock. Concurrency is derived from overlapping recorded times.",
      "Text from the trace (inputs, outputs, errors) was redacted by pattern matching on import and shortened; stack traces are not kept. Pattern matching can miss secrets.",
      "A retry is inferred when the same tool runs again with the same input after a failure. Failure categories come from the recorded error text; root causes are inferred from the order of events.",
    ];
    if (!toolSteps && tree.agents.length)
      limitations.push(
        `The trace has ${tree.agents.length} agent span${tree.agents.length === 1 ? "" : "s"} but no tool spans. Either the agents called no tools, or the instrumentation did not record their tool calls (for example, OpenInference's CrewAI instrumentor records none for agents that act through text rather than function calling). No failures found here does not mean no tool failed.`,
      );
    if (toolSteps && withInput < toolSteps) limitations.push(`${toolSteps - withInput} of ${toolSteps} tool calls have no recorded input, so identical retries of those cannot be told apart from different calls.`);
    if (!tree.root) limitations.push(tree.orphans ? `${tree.orphans} spans reference a parent span that is not in the file: the trace is incomplete and its outcome is unknown.` : "The trace has more than one root span; its outcome is unknown.");
    if (parsed.truncated) limitations.push(`The file had more than ${opts.maxSpans.toLocaleString("en-US")} spans; the rest were not read.`);
    runs.push({
      framework: "opentelemetry",
      conversation: {
        id: traceId,
        title: safeText(tree.root ? `${tree.root.subject ?? tree.root.name}${t.service ? ` (${t.service})` : ""}` : t.service, 200),
        executionStatus,
        model: models.length ? safeText(models.join(", "), 200) : null,
        repository: null,
        createdAt: iso(times[0]),
        updatedAt: iso(times[times.length - 1]),
        agent: tree.agents.length ? safeText(tree.agents.join(", "), 200) : t.service,
      },
      steps: tree.steps,
      notes: tree.notes,
      eventCount: t.spans.length,
      unknownEventKinds: [],
      limitations,
      profile: TRACE_PROFILE,
      fetchedAt: opts.fetchedAt,
      graph: { agents: tree.agents, handoffs: tree.handoffs, instrumentation: [...t.scopes], service: t.service },
    });
  }
  return runs;
}
