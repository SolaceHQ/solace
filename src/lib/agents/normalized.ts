/**
 * The normalised execution model: what every ingestion source is turned into before analysis.
 *
 *   source events ──► adapter (one per source) ──► NormalizedRun ──► buildReport() ──► AgentReport
 *
 * An adapter (src/lib/agents/adapters/) knows one source's event format. It pairs calls with results,
 * reads statuses and errors from that source's recorded fields, and states the source's limitations.
 * Everything after that point (incidents, retries, findings, outcome, root cause, statistics) is
 * source-independent and lives in analysis.ts and buildReport() below. Pure and deterministic.
 */
import type { AgentReport, NoteStep, TimelineStep, ToolStep } from "./types";
import { analyse, type AnalysisProfile } from "./analysis";

/** Inputs and outputs longer than this many characters are shortened (and say by how much). */
export const MAX_TEXT = 2_000;

export const clipText = (s: string | null) => (s === null ? null : s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}… (${s.length - MAX_TEXT} more characters)` : s);

/** Milliseconds since the epoch for an ISO timestamp, or null when absent or unparseable. */
export const msOf = (s: string | null) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

export interface NormalizedRun {
  /** The framework that produced the events. */
  framework: AgentReport["framework"];
  /** The run being investigated: id, title, recorded status, model, timestamps. */
  conversation: AgentReport["conversation"];
  /** Tool calls, each paired with its result where one was recorded. Ordered by `seq`. */
  steps: ToolStep[];
  /** Messages and errors that are not results of a call. Share the `seq` numbering with `steps`. */
  notes: NoteStep[];
  /** How many source events were read (after discarding entries that are not events). */
  eventCount: number;
  /** Event kinds the adapter did not interpret, in first-seen order. Listed, never guessed at. */
  unknownEventKinds: string[];
  /** What this source's record can and cannot show, in display order. */
  limitations: string[];
  /** Source conventions the analysis needs (see AnalysisProfile). */
  profile: AnalysisProfile;
  /** When the events were read. */
  fetchedAt: string;
  /** Multi-agent structure, for sources that record it (traces): used by the execution graph. */
  graph?: RunGraph;
}

export interface RunGraph {
  /** Agents seen in the record, by their recorded names (a name is not an identity). */
  agents: string[];
  handoffs: { from: string | null; to: string | null; at: string | null }[];
  /** Instrumentation libraries that produced the record (OpenTelemetry scopes). */
  instrumentation?: string[];
  service?: string | null;
}

/** Turn a normalised run into an investigation report. The same for every source. */
export function buildReport(run: NormalizedRun): AgentReport {
  const steps = [...run.steps].sort((a, b) => a.seq - b.seq);
  const analysis = analyse(steps, run.notes, run.conversation.executionStatus, run.profile);

  const timeline: TimelineStep[] = [...steps, ...run.notes].sort((a, b) => a.seq - b.seq);
  const failures = steps.filter((s) => s.status === "failed").length;
  const starts = timeline.map((s) => msOf(s.type === "tool" ? s.startedAt : s.at)).filter((x): x is number => x !== null);
  const ends = steps.map((s) => msOf(s.finishedAt)).filter((x): x is number => x !== null);
  const all = [...starts, ...ends];
  const durationMs = all.length >= 2 ? Math.max(...all) - Math.min(...all) : null;

  return {
    schema: "solace.agent-investigation.v2",
    framework: run.framework,
    conversation: run.conversation,
    summary: analysis.summary,
    outcome: analysis.outcome,
    rootCause: analysis.rootCause,
    timeline,
    findings: analysis.findings,
    stats: { events: run.eventCount, toolCalls: steps.length, failures, retries: analysis.retries, durationMs, unknownEventKinds: run.unknownEventKinds },
    limitations: run.limitations,
    fetchedAt: run.fetchedAt,
  };
}
