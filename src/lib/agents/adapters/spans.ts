/**
 * Shared span-tree normalisation for trace formats (OpenTelemetry, OpenAI Agents SDK): a parsed span ->
 * ToolStep / NoteStep, the acting agent from the span's ancestors, parallel calls from overlapping
 * times. Pure and deterministic. Every text field is redacted (pattern-based) and shortened.
 */
import { redact } from "../../ingest/redact";
import type { AnalysisProfile } from "../analysis";
import type { NoteStep, ToolStep } from "../types";
import { clipText } from "../normalized";

/** A span as the adapters see it, whatever the source format. Times in nanoseconds since the epoch. */
export interface Span {
  id: string;
  traceId: string;
  parentId: string | null;
  name: string;
  startNs: bigint | null;
  endNs: bigint | null;
  /** What the span is, read from the source's own attributes (see each adapter). */
  role: "tool" | "model" | "agent" | "handoff" | "guardrail" | "other";
  /** Tool name, model name, agent name or handoff target, as recorded. */
  subject: string | null;
  input: string | null;
  output: string | null;
  /** The recorded error, if the span ended in one. */
  error: string | null;
  /** Handoffs: the agents on either side, when recorded. */
  from?: string | null;
  to?: string | null;
}

export const safeText = (s: string | null | undefined, max?: number) => {
  if (s === null || s === undefined || s === "") return null;
  const r = redact(String(s));
  return max ? (r.length > max ? `${r.slice(0, max)}…` : r) : clipText(r);
};

export const isoOfNs = (ns: bigint | null) => (ns === null ? null : new Date(Number(ns / 1_000_000n)).toISOString());
export const msBetween = (a: bigint | null, b: bigint | null) => (a !== null && b !== null && b >= a ? Number((b - a) / 1_000n) / 1000 : null);

/** First line of an error, without stack traces (they carry local paths and are not needed). */
export function errorLine(s: string | null): string | null {
  if (!s) return null;
  const lines = s.split(/\r?\n|Traceback \(most recent call last\)/).map((l) => l.trim());
  let line = lines[0];
  // A bare status line ("Exit code 1") says little: keep the line after it unless it starts a stack trace.
  if (line && line.length <= 40 && lines[1] && !/^(File "|at |Traceback|\s*$)/.test(lines[1])) line = `${line}: ${lines[1]}`;
  return safeText(line || s.trim().split("\n")[0], 300);
}

export const TRACE_PROFILE: AnalysisProfile = {
  isShellStep: (s) => /^(shell|bash|terminal|run_(shell_)?command|execute_command|sh|cmd|local_shell)$/i.test(s.tool),
  isRunError: (n) => n.type === "error" && n.role === "run",
  isFailedStatus: (status) => status === "failed",
  hasEnded: (status) => status !== null,
  runNoun: "trace",
};

export interface SpanTree {
  steps: ToolStep[];
  notes: NoteStep[];
  /** Agents seen (by recorded name), in first-seen order. */
  agents: string[];
  /** Handoffs as recorded: from -> to. */
  handoffs: { from: string | null; to: string | null; at: string | null }[];
  /** Spans whose parent is not in the record. */
  orphans: number;
  /** Spans not interpreted as a call, agent, handoff or guardrail (chains, graph nodes, turns, ...). */
  other: number;
  root: Span | null;
  parallel: number;
  /** Successful model calls (counted, not shown as steps). */
  modelCalls: number;
}

/** Turn the spans of one trace into timeline steps. */
export function spanTree(spans: Span[], opts: { modelCalls: boolean }): SpanTree {
  const byId = new Map(spans.map((s) => [s.id, s]));
  const order = [...spans].sort((a, b) => (a.startNs ?? 0n) < (b.startNs ?? 0n) ? -1 : (a.startNs ?? 0n) > (b.startNs ?? 0n) ? 1 : a.id.localeCompare(b.id));
  const actorOf = (s: Span): string | null => {
    let p = s.parentId ? byId.get(s.parentId) : undefined;
    for (let i = 0; p && i < 200; i++) {
      if (p.role === "agent") return p.subject ?? p.name;
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    return null;
  };
  const roots = spans.filter((s) => !s.parentId || !byId.has(s.parentId));
  const orphans = roots.filter((s) => s.parentId).length;
  const root = roots.length === 1 && !roots[0].parentId ? roots[0] : null;

  const steps: ToolStep[] = [];
  const notes: NoteStep[] = [];
  const agents: string[] = [];
  const handoffs: SpanTree["handoffs"] = [];
  let other = 0;
  let models = 0;
  let seq = 0;
  for (const s of order) {
    const at = isoOfNs(s.startNs);
    const actor = actorOf(s);
    if (s.role === "agent") {
      const name = s.subject ?? s.name;
      if (!agents.includes(name)) agents.push(name);
      if (s.error && s !== root) notes.push({ type: "error", id: s.id, seq: seq++, at: isoOfNs(s.endNs) ?? at, role: "agent", text: `${name}: ${errorLine(s.error)}`, eventId: s.id });
      continue;
    }
    if (s.role === "handoff") {
      const from = s.from ?? actor;
      handoffs.push({ from, to: s.to ?? s.subject, at });
      notes.push({ type: "message", id: s.id, seq: seq++, at, role: "handoff", text: `${from ?? "An agent"} handed off to ${s.to ?? s.subject ?? "another agent"}.`, eventId: s.id });
      continue;
    }
    if (s.role === "guardrail") {
      if (s.error) notes.push({ type: "error", id: s.id, seq: seq++, at, role: "guardrail", text: `Guardrail ${s.subject ?? s.name}: ${errorLine(s.error)}`, eventId: s.id });
      continue;
    }
    if (s.role === "model" && !opts.modelCalls) {
      if (s.error) notes.push({ type: "error", id: s.id, seq: seq++, at: isoOfNs(s.endNs) ?? at, role: "model", text: `Model call${s.subject ? ` (${safeText(s.subject, 120)})` : ""}${actor ? ` by ${safeText(actor, 120)}` : ""} failed: ${errorLine(s.error)}`, eventId: s.id });
      else models++;
      continue;
    }
    if (s.role === "tool" || (s.role === "model" && opts.modelCalls)) {
      const tool = s.role === "model" ? "model call" : (s.subject ?? s.name);
      const target = s.role === "model" ? (s.subject ? safeText(s.subject, 120) : null) : null;
      const failure = s.error ? `Tool reported an error: ${(errorLine(s.error) ?? "").replace(/\.+$/, "")}` : null;
      steps.push({
        type: "tool",
        id: s.id,
        seq: seq++,
        tool: safeText(tool, 120) ?? "unknown",
        label: target ? `${tool}: ${target}` : tool,
        target,
        input: s.role === "model" ? null : safeText(s.input),
        output: s.role === "model" ? null : safeText(s.output),
        startedAt: at,
        finishedAt: isoOfNs(s.endNs),
        durationMs: msBetween(s.startNs, s.endNs),
        status: s.endNs === null ? "no-result" : s.error ? "failed" : "succeeded",
        failure,
        retryOf: null,
        riskFlag: null,
        actionEventId: s.id,
        resultEventId: s.endNs === null ? null : s.id,
        ...(actor ? { actor: safeText(actor, 120)! } : {}),
      });
      continue;
    }
    if (s.error && s === root) continue; // reported as the run's ending below
    other++;
  }
  if (root?.error) notes.push({ type: "error", id: `${root.id}:end`, seq: seq++, at: isoOfNs(root.endNs), role: "run", text: `${root.subject ?? root.name}: ${errorLine(root.error)}`, eventId: root.id });

  // Calls whose recorded times overlap ran concurrently (derived from timestamps only).
  let parallel = 0;
  const timed = steps.filter((s) => s.startedAt && s.finishedAt);
  const startNs = new Map(spans.map((s) => [s.id, s]));
  for (let i = 0; i < timed.length; i++) {
    const a = startNs.get(timed[i].id)!;
    const b = timed[i + 1] && startNs.get(timed[i + 1].id);
    if (b && a.endNs !== null && b.startNs !== null && b.startNs < a.endNs) {
      parallel++;
      notes.push({ type: "message", id: `${b.id}:parallel`, seq: timed[i + 1].seq, at: isoOfNs(b.startNs), role: "trace", text: `Step #${timed[i + 1].seq} started before step #${timed[i].seq} finished: they ran concurrently (from the recorded times).`, eventId: b.id });
    }
  }
  return { steps, notes, agents, handoffs, orphans, other, root, parallel, modelCalls: models };
}
