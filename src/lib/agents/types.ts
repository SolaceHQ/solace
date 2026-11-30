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

export interface Finding {
  id: string;
  rule: "unrecovered-failure" | "repeated-failure" | "recovered-retry" | "execution-error" | "rejected-action" | "high-risk-action" | "missing-result";
  severity: Severity;
  confidence: Confidence;
  title: string;
  detail: string;
  /** Timeline step ids the finding rests on. */
  steps: string[];
  /** Raw OpenHands event ids, for traceability. */
  events: string[];
}

export interface AgentReport {
  schema: "solace.agent-investigation.v1";
  framework: "openhands";
  conversation: { id: string; title: string | null; executionStatus: string | null; model: string | null; repository: string | null; createdAt: string | null; updatedAt: string | null };
  summary: string;
  timeline: TimelineStep[];
  findings: Finding[];
  stats: { events: number; toolCalls: number; failures: number; retries: number; durationMs: number | null; unknownEventKinds: string[] };
  limitations: string[];
  fetchedAt: string;
}
