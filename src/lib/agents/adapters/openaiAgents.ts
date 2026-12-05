/**
 * OpenAI Agents SDK adapter: the SDK's own trace export -> NormalizedRun (one per trace). Pure.
 *
 * Input: what the SDK's tracing exports (`Trace.export()` and `Span.export()`, the objects a
 * TracingProcessor receives and the OpenAI traces ingest endpoint is sent): `{ traces: [...], spans: [...] }`,
 * `{ data: [...] }`, a plain array, or one object per line. Span types read: agent, function (tool calls),
 * handoff, guardrail, generation and response (model calls). Others (custom, turn, task, mcp_tools,
 * speech, transcription) are counted, not interpreted. A span failed when its `error` is set.
 */
import type { NormalizedRun } from "../normalized";
import { safeText, spanTree, TRACE_PROFILE, type Span } from "./spans";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
const asText = (v: unknown) => (v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v));

function ns(iso: unknown): bigint | null {
  const s = str(iso);
  if (!s) return null;
  const m = /^(.*?)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(s);
  const ms = Date.parse(m ? `${m[1]}${m[3]}` : s);
  if (!Number.isFinite(ms)) return null;
  const frac = m?.[2] ? BigInt((m[2] + "000000000").slice(0, 9)) : 0n;
  return BigInt(ms) * 1_000_000n + frac;
}

const isSpan = (o: Obj) => o.object === "trace.span" || (typeof o.span_data === "object" && o.span_data !== null);
const isTrace = (o: Obj) => o.object === "trace";

/** Does this parsed input look like an OpenAI Agents SDK trace export? */
export function isOpenAIAgentsExport(docs: unknown[]): boolean {
  const items = flatten(docs);
  return items.some((o) => isSpan(o));
}

function flatten(docs: unknown[]): Obj[] {
  const out: Obj[] = [];
  for (const d of docs) {
    if (Array.isArray(d)) out.push(...d.map(obj));
    else {
      const o = obj(d);
      if (Array.isArray(o.spans) || Array.isArray(o.traces) || Array.isArray(o.data)) {
        for (const k of ["traces", "spans", "data"]) if (Array.isArray(o[k])) out.push(...(o[k] as unknown[]).map(obj));
      } else out.push(o);
    }
  }
  return out;
}

function toSpan(o: Obj): Span | null {
  const id = str(o.id);
  const traceId = str(o.trace_id);
  if (!id || !traceId) return null;
  const d = obj(o.span_data);
  const type = str(d.type) ?? "unknown";
  const err = o.error ? obj(o.error) : null;
  const errData = err ? obj(err.data) : {};
  const error = err ? [str(err.message), str(errData.error)].filter(Boolean).join(": ") || "error (no message recorded)" : null;
  const base = { id, traceId, parentId: str(o.parent_id), name: str(d.name) ?? type, startNs: ns(o.started_at), endNs: ns(o.ended_at), error, input: null, output: null };
  switch (type) {
    case "function":
      return { ...base, role: "tool", subject: str(d.name), input: asText(d.input), output: asText(d.output) };
    case "agent":
      return { ...base, role: "agent", subject: str(d.name) };
    case "handoff":
      return { ...base, role: "handoff", subject: str(d.to_agent), from: str(d.from_agent), to: str(d.to_agent) };
    case "guardrail":
      return { ...base, role: "guardrail", subject: str(d.name), error: error ?? (d.triggered === true ? "tripwire triggered" : null) };
    case "generation":
      return { ...base, role: "model", subject: str(d.model) };
    case "response":
      return { ...base, role: "model", subject: null };
    default:
      return { ...base, role: "other", subject: str(d.name) ?? type };
  }
}

export function normalizeOpenAIAgents(docs: unknown[], opts: { fetchedAt: string; fileName: string; maxSpans: number }): NormalizedRun[] {
  const items = flatten(docs);
  const traces = new Map<string, Obj>();
  for (const t of items.filter(isTrace)) if (str(t.id)) traces.set(str(t.id)!, t);
  const spans: Span[] = [];
  let truncated = false;
  for (const o of items.filter(isSpan)) {
    if (spans.length >= opts.maxSpans) {
      truncated = true;
      break;
    }
    const s = toSpan(o);
    if (s) spans.push(s);
  }
  const byTrace = new Map<string, Span[]>();
  for (const s of spans) byTrace.set(s.traceId, [...(byTrace.get(s.traceId) ?? []), s]);

  const redactedErrors = spans.some((s) => /details are redacted/i.test(s.error ?? ""));
  const runs: NormalizedRun[] = [];
  for (const [traceId, list] of byTrace) {
    const tree = spanTree(list, { modelCalls: false });
    const meta = traces.get(traceId);
    const times = list.flatMap((s) => [s.startNs, s.endNs]).filter((x): x is bigint => x !== null).sort((a, b) => (a < b ? -1 : 1));
    const iso = (n: bigint | undefined) => (n === undefined ? null : new Date(Number(n / 1_000_000n)).toISOString());
    const limitations = [
      `Built only from the ${list.length.toLocaleString("en-US")} spans of this trace in the imported file (${opts.fileName}), as the OpenAI Agents SDK's tracing recorded them.`,
      tree.other ? `${tree.other.toLocaleString("en-US")} spans of other types (tasks, turns, custom spans, MCP tool listings) are not shown as steps.` : "Every span had a recognised type.",
      `Model calls are not shown as steps (${tree.modelCalls.toLocaleString("en-US")} succeeded); a failed model call is shown as an error. Prompts and completions are not kept.`,
      "Text from the trace (tool inputs and outputs, errors) was redacted by pattern matching on import and shortened. Pattern matching can miss secrets.",
      "A retry is inferred when the same tool runs again with the same input after a failure. Root causes are inferred from the order of events.",
    ];
    if (redactedErrors) limitations.push("The SDK redacted tool error details in this trace (\"Error details are redacted\"), so failures show that a tool failed but not why. Failure categories cannot be read from it.");
    if (!tree.root) limitations.push(tree.orphans ? `${tree.orphans} spans reference a parent span that is not in the file: the trace is incomplete and its outcome is unknown.` : "The trace has more than one top-level span; its outcome is unknown.");
    if (truncated) limitations.push(`The file had more than ${opts.maxSpans.toLocaleString("en-US")} spans; the rest were not read.`);
    if (!meta) limitations.push("The trace's own record (workflow name, group) is not in the file.");
    const executionStatus = tree.root ? (tree.root.error ? "failed" : tree.root.endNs !== null ? "completed" : null) : null;
    runs.push({
      framework: "openai-agents",
      conversation: {
        id: traceId,
        title: safeText(str(meta?.workflow_name) ?? tree.root?.subject ?? tree.root?.name ?? null, 200),
        executionStatus,
        model: null,
        repository: null,
        createdAt: iso(times[0]),
        updatedAt: iso(times[times.length - 1]),
        agent: tree.agents.length ? safeText(tree.agents.join(", "), 200) : null,
      },
      steps: tree.steps,
      notes: tree.notes,
      eventCount: list.length,
      unknownEventKinds: [],
      limitations,
      profile: TRACE_PROFILE,
      fetchedAt: opts.fetchedAt,
      graph: { agents: tree.agents, handoffs: tree.handoffs },
    });
  }
  return runs;
}
