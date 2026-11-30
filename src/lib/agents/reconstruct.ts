/**
 * Reconstruct an OpenHands conversation into an investigation. Pure and deterministic.
 * Field names follow the OpenHands Cloud API reference (events/search): ActionEvent carries tool_name,
 * tool_call_id, tool_call.arguments (JSON string) and an optional typed `action`; ObservationEvent
 * answers it by tool_call_id with observation.content / is_error (and exit_code for terminal tools);
 * AgentErrorEvent, ConversationErrorEvent, ServerErrorEvent and UserRejectObservation report failures.
 * Unknown event kinds are counted and listed, never interpreted.
 */
import type { AgentReport, Finding, NoteStep, Severity, TimelineStep, ToolStep } from "./types";

const MAX_TEXT = 2_000;
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const clip = (s: string | null) => (s === null ? null : s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}… (${s.length - MAX_TEXT} more characters)` : s);
const ms = (s: string | null) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

/** Text from a content array ([{type:"text", text}]) or a string. */
function textOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) return null;
  const parts = v.map((x) => str(obj(x).text)).filter((x): x is string => !!x);
  return parts.length ? parts.join("\n") : null;
}

const HANDLED = new Set(["ActionEvent", "ObservationEvent", "AgentErrorEvent", "ConversationErrorEvent", "ServerErrorEvent", "UserRejectObservation", "MessageEvent"]);
/** Kinds that carry no execution facts for an investigation (prompts, token streams, bookkeeping). */
const IGNORED = new Set(["SystemPromptEvent", "TokenEvent", "StreamingDeltaEvent", "LLMCompletionLogEvent", "ConversationStateUpdateEvent", "Condensation", "CondensationRequest", "CondensationSummaryEvent", "PauseEvent", "InterruptEvent", "HookExecutionEvent", "ACPToolCallEvent"]);

/** What a call targets: a terminal command, a file path, or nothing identifiable. */
function targetOf(action: Obj): string | null {
  return str(action.command) && str(action.path) ? `${action.command} ${action.path}` : (str(action.path) ?? str(action.command));
}

export function reconstructConversation(
  conv: AgentReport["conversation"],
  rawEvents: unknown[],
  opts: { truncated: boolean; fetchedAt: string },
): AgentReport {
  const events = rawEvents.map(obj).filter((e) => typeof e.kind === "string");
  const tools = new Map<string, ToolStep>();
  const notes: NoteStep[] = [];
  const unknown = new Set<string>();
  let seq = 0;

  for (const e of events) {
    const kind = e.kind as string;
    const id = str(e.id) ?? `event-${seq}`;
    const at = str(e.timestamp);
    if (!HANDLED.has(kind)) {
      if (!IGNORED.has(kind)) unknown.add(kind);
      continue;
    }
    if (kind === "ActionEvent") {
      const callId = str(e.tool_call_id) ?? id;
      const action = obj(e.action);
      const call = obj(e.tool_call);
      const tool = str(e.tool_name) ?? str(call.name) ?? "unknown tool";
      const target = targetOf(action);
      tools.set(callId, {
        type: "tool",
        id: callId,
        seq: seq++,
        tool,
        label: target ? `${tool}: ${target}` : tool,
        target,
        input: clip(str(call.arguments) ?? (Object.keys(action).length ? JSON.stringify(action) : null)),
        output: null,
        startedAt: at,
        finishedAt: null,
        durationMs: null,
        status: "no-result",
        failure: null,
        retryOf: null,
        riskFlag: e.security_risk === "HIGH" ? "HIGH" : null,
        actionEventId: id,
        resultEventId: null,
      });
      continue;
    }
    if (kind === "ObservationEvent" || kind === "AgentErrorEvent" || kind === "UserRejectObservation") {
      const callId = str(e.tool_call_id);
      const step = callId ? tools.get(callId) : undefined;
      if (!step) {
        // A result without a recorded call: keep it visible rather than drop it.
        notes.push({ type: "error", id, seq: seq++, at, role: kind, text: `${kind} for a tool call that is not in the fetched events (${callId ?? "no id"}).`, eventId: id });
        continue;
      }
      step.resultEventId = id;
      step.finishedAt = at;
      const a = ms(step.startedAt), b = ms(at);
      step.durationMs = a !== null && b !== null && b >= a ? b - a : null;
      if (kind === "AgentErrorEvent") {
        step.status = "failed";
        step.failure = `Agent error: ${str(e.error) ?? "no message"}`;
        step.output = clip(str(e.error));
      } else if (kind === "UserRejectObservation") {
        step.status = "rejected";
        step.failure = `${e.rejection_source === "hook" ? "Blocked by a hook" : "Rejected by the user"}: ${str(e.rejection_reason) ?? "no reason given"}`;
      } else {
        const o = obj(e.observation);
        const out = textOf(o.content);
        step.output = clip(out);
        const exit = typeof o.exit_code === "number" ? o.exit_code : null;
        if (o.is_error === true) {
          step.status = "failed";
          step.failure = `Tool reported an error${out ? `: ${out.split("\n")[0].slice(0, 200)}` : ""}`;
        } else if (exit !== null && exit !== 0) {
          step.status = "failed";
          step.failure = `Command exited with code ${exit}${o.timeout === true ? " (timed out)" : ""}`;
        } else if (o.timeout === true) {
          step.status = "failed";
          step.failure = "Command timed out";
        } else step.status = "succeeded";
      }
      continue;
    }
    if (kind === "ConversationErrorEvent" || kind === "ServerErrorEvent") {
      notes.push({ type: "error", id, seq: seq++, at, role: kind === "ServerErrorEvent" ? "server" : "conversation", text: `${str(e.code) ?? "error"}: ${str(e.detail) ?? "no detail"}`, eventId: id });
      continue;
    }
    if (kind === "MessageEvent") {
      const m = obj(e.llm_message);
      const text = textOf(m.content);
      if (text) notes.push({ type: "message", id, seq: seq++, at, role: str(m.role) ?? str(e.source) ?? "message", text: clip(text)!, eventId: id });
    }
  }

  // Retries: a call repeating an earlier failed call (same tool and same target). Inferred from fields.
  const steps = [...tools.values()].sort((a, b) => a.seq - b.seq);
  for (const s of steps) {
    if (!s.target) continue;
    const prev = steps.filter((p) => p.seq < s.seq && p.tool === s.tool && p.target === s.target && p.status === "failed").pop();
    if (prev) s.retryOf = prev.id;
  }

  const timeline: TimelineStep[] = [...steps, ...notes].sort((a, b) => a.seq - b.seq);
  const findings = findingsFor(steps, notes);
  const failures = steps.filter((s) => s.status === "failed").length;
  const times = timeline.map((s) => ms(s.type === "tool" ? s.startedAt : s.at)).filter((x): x is number => x !== null);
  const endTimes = steps.map((s) => ms(s.finishedAt)).filter((x): x is number => x !== null);
  const all = [...times, ...endTimes];
  const durationMs = all.length >= 2 ? Math.max(...all) - Math.min(...all) : null;

  const limitations = [
    "Built only from the events OpenHands Cloud returns for this conversation. Anything the agent did that produced no event is not visible.",
    "Durations are measured between a tool call's event and its result's event, so they include any scheduling delay between the two.",
    `Inputs and outputs longer than ${MAX_TEXT.toLocaleString("en-US")} characters are shortened.`,
    "A retry is inferred when the same tool runs again on the same target after a failure; intent is not recorded.",
  ];
  if (opts.truncated) limitations.push(`Only the first ${events.length.toLocaleString("en-US")} events were fetched; later activity is not included.`);
  if (unknown.size) limitations.push(`${unknown.size} event kind${unknown.size === 1 ? " is" : "s are"} not interpreted: ${[...unknown].join(", ")}.`);

  const worst = findings[0]?.severity;
  const summary =
    steps.length === 0
      ? "No tool calls were recorded in the fetched events."
      : `${steps.length} tool call${steps.length === 1 ? "" : "s"}, ${failures} failed${findings.length ? `; ${findings.length} finding${findings.length === 1 ? "" : "s"}${worst ? `, highest severity ${worst}` : ""}` : "; no findings"}.`;

  return {
    schema: "solace.agent-investigation.v1",
    framework: "openhands",
    conversation: conv,
    summary,
    timeline,
    findings,
    stats: { events: events.length, toolCalls: steps.length, failures, retries: steps.filter((s) => s.retryOf).length, durationMs, unknownEventKinds: [...unknown] },
    limitations,
    fetchedAt: opts.fetchedAt,
  };
}

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Findings from explicit, documented rules. Every finding names the steps and events it rests on. */
export function findingsFor(steps: ToolStep[], notes: NoteStep[]): Finding[] {
  const out: Finding[] = [];
  const add = (f: Omit<Finding, "id">) => out.push({ id: `f${out.length + 1}`, ...f });
  const ev = (s: ToolStep) => [s.actionEventId, s.resultEventId].filter((x): x is string => !!x);

  // Failures that a later call of the same tool on the same target did not recover.
  const failed = steps.filter((s) => s.status === "failed");
  for (const s of failed) {
    const recovered = steps.find((r) => r.seq > s.seq && r.retryOf && r.tool === s.tool && r.target === s.target && r.status === "succeeded");
    if (recovered) {
      add({ rule: "recovered-retry", severity: "low", confidence: "medium", title: `${s.tool} failed, then succeeded on retry`, detail: `${s.failure}. A later call of the same tool on the same target succeeded.`, steps: [s.id, recovered.id], events: [...ev(s), ...ev(recovered)] });
    } else {
      add({ rule: "unrecovered-failure", severity: "medium", confidence: "high", title: `${s.tool} failed and was not recovered`, detail: `${s.failure}. No later call of the same tool on the same target succeeded.`, steps: [s.id], events: ev(s) });
    }
  }
  // The same tool failing three or more times.
  const byTool = new Map<string, ToolStep[]>();
  for (const s of failed) byTool.set(s.tool, [...(byTool.get(s.tool) ?? []), s]);
  for (const [tool, list] of byTool) {
    if (list.length >= 3)
      add({ rule: "repeated-failure", severity: "high", confidence: "high", title: `Repeated ${tool} failures`, detail: `${tool} failed ${list.length} times in this execution.`, steps: list.map((s) => s.id), events: list.flatMap(ev) });
  }
  for (const n of notes.filter((x) => x.type === "error" && (x.role === "conversation" || x.role === "server")))
    add({ rule: "execution-error", severity: "high", confidence: "high", title: n.role === "server" ? "Agent server error" : "Conversation error", detail: n.text, steps: [n.id], events: [n.eventId] });
  for (const s of steps.filter((x) => x.status === "rejected"))
    add({ rule: "rejected-action", severity: "medium", confidence: "high", title: `${s.tool} call was not allowed to run`, detail: s.failure ?? "Rejected.", steps: [s.id], events: ev(s) });
  for (const s of steps.filter((x) => x.riskFlag === "HIGH"))
    add({ rule: "high-risk-action", severity: "medium", confidence: "high", title: `Agent marked a ${s.tool} call as high risk`, detail: `OpenHands recorded security_risk = HIGH for "${s.label}". This is the agent's own assessment.`, steps: [s.id], events: ev(s) });
  const pending = steps.filter((x) => x.status === "no-result");
  if (pending.length)
    add({ rule: "missing-result", severity: "low", confidence: "medium", title: `${pending.length} tool call${pending.length === 1 ? " has" : "s have"} no recorded result`, detail: "No result event was found for these calls in the fetched events. They may still be running, or their results were not returned.", steps: pending.map((s) => s.id), events: pending.flatMap(ev) });

  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((f, i) => ({ ...f, id: `f${i + 1}` }));
}
