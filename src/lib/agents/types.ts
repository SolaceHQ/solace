/** Agent execution investigation model. Everything in it is derived from recorded events only. */
export type Severity = "high" | "medium" | "low";
export type Confidence = "high" | "medium" | "low";

export interface ToolStep {
  type: "tool";
  /** OpenHands tool_call_id: links the call and its result. */
  id: string;
  seq: number;
  tool: string;
  /** Short human description of the call (command, path, or tool name). */
  label: string;
  target: string | null;
  input: string | null;
  output: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  status: "succeeded" | "failed" | "rejected" | "no-result";
  /** Why it failed, from the recorded fields (is_error, exit code, agent error, rejection). */
  failure: string | null;
  /** Earlier failed step this one repeats (same tool and target). Inferred. */
  retryOf: string | null;
  riskFlag: "HIGH" | null;
  actionEventId: string | null;
  resultEventId: string | null;
  /**
   * SDK runs only: a keyed hash equal for identical calls within the run (target and input are not
   * captured by default). Used to recognise repeats; never shown. Absent for OpenHands.
   */
  fingerprint?: string;
}

export interface NoteStep {
  type: "message" | "error";
  id: string;
  seq: number;
  at: string | null;
  role: string;
  text: string;
  eventId: string;
}

export type TimelineStep = ToolStep | NoteStep;

/** What kind of failure a call hit. From recorded fields where possible, otherwise from the output text. */
export type FailureCategory = "permission" | "not-found" | "timeout" | "network" | "test-failure" | "command-failed" | "tool-error" | "agent-error" | "rejected";

/** How a failed operation was recovered (inferred from the recorded calls). */
export type Recovery = "blind-retry" | "changed-retry" | "fixed-then-rerun";

export type FindingRule =
  | "run-ended-with-error"
  | "unresolved-failure"
  | "recovered-failure"
  | "rejected-action"
  | "recurring-failure-pattern"
  | "high-risk-action"
  | "missing-result";

export interface Finding {
  id: string;
  rule: FindingRule;
  severity: Severity;
  /** high: read from recorded fields. medium/low: depends on an inference (grouping, category, cause). */
  confidence: Confidence;
  /** "recorded" when the finding restates recorded facts only; "inferred" when it interprets them. */
  basis: "recorded" | "inferred";
  title: string;
  /** What happened, from the evidence. */
  detail: string;
  /** What to do about it. Advice, not a recorded fact. */
  recommendation: string | null;
  category?: FailureCategory;
  recovery?: Recovery;
  /** Timeline step ids the finding rests on. */
  steps: string[];
  /** Raw source event ids (OpenHands or SDK), for traceability. */
  events: string[];
  /** Other findings this one is connected to (e.g. the failure a run error followed). */
  related: string[];
}

export interface RootCause {
  /** One-paragraph explanation, every claim traceable to the steps and events below. */
  statement: string;
  /** Always inferred: causality is never recorded by the agent. */
  confidence: Confidence;
  steps: string[];
  events: string[];
  /** The finding that describes the cause, when there is one. */
  findingId: string | null;
}

export type OutcomeStatus = "failed" | "completed" | "completed-with-unresolved-failures" | "unknown";

export interface AgentReport {
  /** v2 adds outcome, root cause, recommendations and incident-based findings. v1 reports (stored earlier) lack them. */
  schema: "solace.agent-investigation.v1" | "solace.agent-investigation.v2";
  /** "solace-sdk": a run sent by a Solace SDK (solace.ingest.v1). */
  framework: "openhands" | "solace-sdk";
  conversation: { id: string; title: string | null; executionStatus: string | null; model: string | null; repository: string | null; createdAt: string | null; updatedAt: string | null; /** The agent name the run reported (SDK runs only). */ agent?: string | null };
  summary: string;
  outcome?: { status: OutcomeStatus; text: string };
  rootCause?: RootCause | null;
  timeline: TimelineStep[];
  findings: Finding[];
  stats: { events: number; toolCalls: number; failures: number; retries: number; durationMs: number | null; unknownEventKinds: string[] };
  limitations: string[];
  fetchedAt: string;
  /** Where the events came from, when it was not a connected agent or the SDK. Absent in older reports. */
  source?: SharedSource;
}

/** A publicly shared OpenHands Cloud conversation, read without the owner's API key. */
export interface SharedSource {
  kind: "openhands-shared";
  /** The canonical share link the events were read from. */
  url: string;
  /** When Solace read the conversation (the same instant as fetchedAt). */
  retrievedAt: string;
  /** Events read, and the total OpenHands reported (null when it did not say). */
  eventsRead: number;
  eventsTotal: number | null;
  /** True when not every event was read (event cap or time limit). */
  incomplete: boolean;
  /** How many text values had recognisable secrets removed before analysis. */
  redactedValues: number;
}
