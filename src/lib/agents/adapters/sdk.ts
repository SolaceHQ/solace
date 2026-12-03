/**
 * SDK adapter: stored solace.ingest.v1 events of one run -> NormalizedRun. Pure and deterministic.
 *
 * The analysis (analysis.ts) reads a few phrases from ToolStep.failure ("exited with code", "timed
 * out", "permission denied", ...). This adapter writes failures in exactly those phrases, and only
 * from recorded fields: an exit code, timed_out, the rejection, or an error type/code that names the
 * condition unambiguously (PermissionError, FileNotFoundError, TimeoutError, ConnectionRefusedError,
 * ConnectionResetError). Nothing is guessed from a generic error type.
 */
import type { Capture, ErrorInfo, IngestEvent } from "../../ingest/contract";
import type { AgentReport, NoteStep, ToolStep } from "../types";
import type { AnalysisProfile } from "../analysis";
import { clipText as clip, MAX_TEXT, msOf as ms, type NormalizedRun } from "../normalized";

/** What is stored about a run (ingest_runs), as the adapter needs it. */
export interface SdkRunMeta {
  runId: string;
  name: string | null;
  agent: string | null;
  model: string | null;
  /** The sending SDK's capture settings (from the envelope); null if unknown. */
  capture: Capture | null;
  /** The first run.end received; later, different ones are ignored and counted. */
  endEventId: string | null;
  endDropped: number | null;
  conflictingEnds: number;
  lateEvents: number;
  lastReceivedAt: string;
}

export interface StoredSdkEvent {
  event: IngestEvent;
  receivedAt: string;
}

export interface SdkNormalizeOptions {
  fetchedAt: string;
  /** Server time (ms), for "no end event received" and clock-skew checks. */
  now: number;
  staleRunMinutes: number;
  skewMinutes: number;
}

const FAILED = new Set(["failed", "cancelled"]);

/** Built per run: which steps are shell calls comes from the recorded `kind`. */
export function sdkProfile(shellSteps: Set<string>): AnalysisProfile {
  return {
    isShellStep: (s) => shellSteps.has(s.id),
    isRunError: (n) => n.type === "error" && n.role === "run",
    isFailedStatus: (status) => FAILED.has(status ?? ""),
    hasEnded: (status) => status !== null,
    runNoun: "run",
  };
}

/** Error types and codes that name a condition unambiguously, as the phrase the analysis recognises. */
const KNOWN: [RegExp, string][] = [
  [/^(PermissionError|EACCES|EPERM)$/, "permission denied"],
  [/^(FileNotFoundError|ENOENT)$/, "no such file"],
  [/^(TimeoutError|ETIMEDOUT)$/, "timed out"],
  [/^(ConnectionRefusedError|ECONNREFUSED)$/, "connection refused"],
  [/^ConnectionResetError$/, "connection reset"],
];

function errorLabel(e: ErrorInfo | undefined): string | null {
  if (!e) return null;
  const parts = [e.type, e.code].filter((x): x is string => !!x);
  if (!parts.length) return null;
  const hint = parts.map((p) => KNOWN.find(([re]) => re.test(p))?.[1]).find(Boolean);
  return `${parts.join(" ")}${hint ? ` (${hint})` : ""}`;
}

const firstLine = (s: string | undefined) => (s ? s.split("\n")[0].slice(0, 200) : null);

function failureOf(e: Extract<IngestEvent, { type: "tool.end" }>, shell: boolean): string | null {
  if (e.status === "succeeded") return null;
  if (e.status === "rejected") return `${e.rejected_by === "policy" ? "Blocked by a policy" : "Rejected by the user"}: ${firstLine(e.error?.message) ?? "no reason given"}`;
  if (typeof e.exit_code === "number" && e.exit_code !== 0) return `Command exited with code ${e.exit_code}${e.timed_out ? " (timed out)" : ""}`;
  if (e.timed_out) return `${shell ? "Command" : "Call"} timed out`;
  const label = errorLabel(e.error);
  const msg = firstLine(e.error?.message);
  return `Tool reported an error${label ? `: ${label}` : ""}${msg ? `${label ? " - " : ": "}${msg}` : ""}`;
}

function noteText(e: ErrorInfo, capture: Capture | null): string {
  const label = [e.type, e.code].filter(Boolean).join(" ") || "error";
  return `${label}: ${e.message ?? (capture?.errors ? "no detail" : "message not captured")}`;
}

/** Missing sequence numbers in [0, max], as at most `limit` ranges like "3" or "7-12". */
function gaps(seqs: number[], limit = 5): { ranges: string[]; missing: number } {
  const have = new Set(seqs);
  const max = Math.max(...seqs);
  const ranges: string[] = [];
  let missing = 0;
  for (let i = 0; i <= max; i++) {
    if (have.has(i)) continue;
    let j = i;
    while (j + 1 <= max && !have.has(j + 1)) j++;
    missing += j - i + 1;
    if (ranges.length < limit) ranges.push(i === j ? `${i}` : `${i}–${j}`);
    i = j;
  }
  return { ranges, missing };
}

const plural = (n: number, w: string) => `${n.toLocaleString("en-US")} ${w}${n === 1 ? "" : "s"}`;

export function normalizeSdk(meta: SdkRunMeta, stored: StoredSdkEvent[], opts: SdkNormalizeOptions): NormalizedRun {
  // Order: SDK sequence number, then timestamp, then event id (deterministic for duplicates).
  const sorted = [...stored].sort((a, b) => a.event.seq - b.event.seq || a.event.ts.localeCompare(b.event.ts) || a.event.event_id.localeCompare(b.event.event_id));
  const tools = new Map<string, ToolStep>();
  const shell = new Set<string>();
  const notes: NoteStep[] = [];
  let seq = 0;
  let start: Extract<IngestEvent, { type: "run.start" }> | null = null;
  let end: Extract<IngestEvent, { type: "run.end" }> | null = null;
  let skewed = 0;

  for (const { event: e, receivedAt } of sorted) {
    const at = e.ts;
    const r = ms(receivedAt), t = ms(at);
    if (r !== null && t !== null && t - r > opts.skewMinutes * 60_000) skewed++;
    switch (e.type) {
      case "run.start":
        start ??= e;
        break;
      case "run.end":
        if (e.event_id !== meta.endEventId) break; // a later, conflicting end: counted in meta, not used
        end = e;
        if (e.status === "failed" && e.error) notes.push({ type: "error", id: e.event_id, seq: seq++, at, role: "run", text: noteText(e.error, meta.capture), eventId: e.event_id });
        break;
      case "tool.start": {
        if (tools.has(e.span_id)) break; // a repeated span id: the first start is kept
        const target = e.target ?? null;
        if (e.kind === "shell") shell.add(e.span_id);
        tools.set(e.span_id, {
          type: "tool",
          id: e.span_id,
          seq: seq++,
          tool: e.tool,
          label: target ? `${e.tool}: ${target}` : e.tool,
          target,
          input: clip(e.input ?? null),
          output: null,
          startedAt: at,
          finishedAt: null,
          durationMs: null,
          status: "no-result",
          failure: null,
          retryOf: null,
          riskFlag: null,
          actionEventId: e.event_id,
          resultEventId: null,
          ...(e.fingerprint ? { fingerprint: e.fingerprint } : {}),
        });
        break;
      }
      case "tool.end": {
        const step = tools.get(e.span_id);
        if (!step || step.resultEventId) {
          notes.push({ type: "error", id: e.event_id, seq: seq++, at, role: "tool.end", text: `A tool result for a call that ${step ? "already has a result" : "is not in the received events"} (${e.span_id}).`, eventId: e.event_id });
          break;
        }
        step.resultEventId = e.event_id;
        step.finishedAt = at;
        const a = ms(step.startedAt), b = ms(at);
        step.durationMs = a !== null && b !== null && b >= a ? b - a : null;
        step.status = e.status;
        step.failure = failureOf(e, shell.has(step.id));
        step.output = clip(e.output ?? null);
        break;
      }
      case "message":
        notes.push({ type: "message", id: e.event_id, seq: seq++, at, role: e.role, text: clip(e.text)!, eventId: e.event_id });
        break;
      case "error":
        notes.push({ type: "error", id: e.event_id, seq: seq++, at, role: e.fatal ? "run" : "agent", text: noteText(e.error, meta.capture), eventId: e.event_id });
        break;
    }
  }

  const times = sorted.map((s) => s.event.ts).sort();
  const conversation: AgentReport["conversation"] = {
    id: meta.runId,
    title: meta.name ?? start?.name ?? null,
    executionStatus: end?.status ?? null,
    model: meta.model ?? start?.model ?? null,
    agent: meta.agent ?? start?.agent ?? null,
    repository: null,
    createdAt: start?.ts ?? times[0] ?? null,
    updatedAt: times[times.length - 1] ?? null,
  };

  // What this record can and cannot show.
  const cap = meta.capture;
  const notCaptured = cap ? (["inputs", "outputs", "errors", "messages"] as const).filter((k) => !cap[k]) : null;
  const captured = cap ? (["inputs", "outputs", "errors", "messages"] as const).filter((k) => cap[k]) : [];
  const limitations = [
    "Built only from the events the Solace SDK sent for this run. Anything the agent did outside instrumented code produced no event and is not visible.",
    "Timestamps come from the agent host's clock. Durations are measured between a call's start and end events.",
  ];
  if (notCaptured === null) limitations.push("The SDK's content-capture settings were not recorded.");
  else if (notCaptured.length === 4) limitations.push("Content capture was off: inputs, outputs, messages and error messages were not sent. Failure categories rely on statuses, exit codes and error types only.");
  else if (notCaptured.length) limitations.push(`Not captured: ${notCaptured.join(", ")}. Findings that depend on them rely on statuses, exit codes and error types.`);
  if (captured.length)
    limitations.push(
      `Captured text (${captured.join(", ")}) was redacted in two passes, both by pattern matching: by the SDK before sending (on by default; a developer can turn it off, and Solace cannot confirm what the SDK removed), then again by the Solace server before storing. Pattern matching can miss secrets, so neither pass is a guarantee and the result has not been independently verified. Inputs and outputs longer than ${MAX_TEXT.toLocaleString("en-US")} characters are shortened.`,
    );
  limitations.push(
    "A retry is inferred when the same tool runs again on the same operation after a failure, until it succeeds. Without captured inputs, the same operation is recognised by the SDK's per-run fingerprint. Intent is not recorded.",
    "Failure categories come from recorded fields (exit codes, timeouts, rejections, error types). Root causes are inferred from the order of events.",
  );
  if (!meta.endEventId) {
    const idle = opts.now - (ms(meta.lastReceivedAt) ?? opts.now);
    limitations.push(
      idle > opts.staleRunMinutes * 60_000
        ? "No run end event was received, and no event has arrived for over an hour: the run may have crashed or its end may have been lost. The outcome is unknown."
        : "No run end event has been received yet: the run may still be in progress. The outcome is unknown.",
    );
  }
  if (meta.endDropped) limitations.push(`The SDK reported ${plural(meta.endDropped, "event")} of this run dropped before delivery.`);
  if (sorted.length) {
    const seqs = sorted.map((s) => s.event.seq);
    const g = gaps(seqs);
    if (g.missing) limitations.push(`${plural(g.missing, "event")} never arrived (missing sequence numbers ${g.ranges.join(", ")}${g.ranges.length < 5 ? "" : ", …"}).`);
    const dup = seqs.length - new Set(seqs).size;
    if (dup) limitations.push(`${plural(dup, "event")} reused a sequence number; those are ordered by timestamp.`);
  }
  if (meta.conflictingEnds) limitations.push(`${plural(meta.conflictingEnds, "further run end event")} ${meta.conflictingEnds === 1 ? "was" : "were"} received and ignored: the first one is used.`);
  if (meta.lateEvents) limitations.push(`Updated with ${plural(meta.lateEvents, "event")} received after the run's end.`);
  if (skewed) limitations.push(`${plural(skewed, "event")} carried a timestamp more than ${opts.skewMinutes} minutes ahead of Solace's clock: the agent host's clock may be wrong.`);

  return {
    framework: "solace-sdk",
    conversation,
    steps: [...tools.values()],
    notes,
    eventCount: sorted.length,
    unknownEventKinds: [],
    limitations,
    profile: sdkProfile(shell),
    fetchedAt: opts.fetchedAt,
  };
}
