/**
 * OpenHands Cloud events CONSTRUCTED FROM THE DOCUMENTED SCHEMA (docs.openhands.dev Cloud API reference,
 * events/search), not recorded from a live account. Used by tests, the e2e mock server and the clearly labelled example investigation in the workspace.
 * Scenario: an agent reads a file, fails to write it twice (permission denied), succeeds on retry,
 * runs a failing test command, and the conversation ends with an error.
 */
const t = (s: number) => new Date(Date.UTC(2026, 10, 29, 12, 0, s)).toISOString();
const action = (id: string, call: string, s: number, tool: string, action: Record<string, unknown>, args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  kind: "ActionEvent",
  id,
  timestamp: t(s),
  source: "agent",
  thought: [],
  tool_name: tool,
  tool_call_id: call,
  tool_call: { id: call, name: tool, arguments: JSON.stringify(args), origin: "completion" },
  llm_response_id: `resp-${id}`,
  action,
  ...extra,
});
const observation = (id: string, call: string, actionId: string, s: number, tool: string, obs: Record<string, unknown>) => ({
  kind: "ObservationEvent",
  id,
  timestamp: t(s),
  source: "environment",
  tool_name: tool,
  tool_call_id: call,
  action_id: actionId,
  observation: obs,
});
const text = (s: string) => [{ type: "text", text: s }];

export const SAMPLE_CONVERSATION = {
  id: "conv-sample-1",
  title: "Fix failing config writer",
  created_at: t(0),
  updated_at: t(40),
  execution_status: "error",
  sandbox_status: "RUNNING",
  llm_model: "example-model",
  selected_repository: "example/repo",
};

export const SAMPLE_EVENTS: unknown[] = [
  { kind: "SystemPromptEvent", id: "e0", timestamp: t(0), source: "agent", system_prompt: { type: "text", text: "..." }, tools: [] },
  { kind: "MessageEvent", id: "e1", timestamp: t(1), source: "user", llm_message: { role: "user", content: text("Update config.yaml and run the tests.") } },
  action("e2", "call-1", 2, "file_editor", { kind: "FileEditorAction", command: "view", path: "/workspace/config.yaml" }, { command: "view", path: "/workspace/config.yaml" }),
  observation("e3", "call-1", "e2", 3, "file_editor", { kind: "FileEditorObservation", command: "view", path: "/workspace/config.yaml", content: text("key: value"), is_error: false }),
  action("e4", "call-2", 4, "file_editor", { kind: "FileEditorAction", command: "create", path: "/workspace/config.yaml" }, { command: "create", path: "/workspace/config.yaml", file_text: "key: new" }),
  observation("e5", "call-2", "e4", 7, "file_editor", { kind: "FileEditorObservation", command: "create", path: "/workspace/config.yaml", content: text("Permission denied: /workspace/config.yaml"), is_error: true }),
  action("e6", "call-3", 8, "file_editor", { kind: "FileEditorAction", command: "create", path: "/workspace/config.yaml" }, { command: "create", path: "/workspace/config.yaml", file_text: "key: new" }),
  observation("e7", "call-3", "e6", 10, "file_editor", { kind: "FileEditorObservation", command: "create", path: "/workspace/config.yaml", content: text("Permission denied: /workspace/config.yaml"), is_error: true }),
  action("e8", "call-4", 11, "file_editor", { kind: "FileEditorAction", command: "create", path: "/workspace/config.yaml" }, { command: "create", path: "/workspace/config.yaml", file_text: "key: new" }),
  observation("e9", "call-4", "e8", 12, "file_editor", { kind: "FileEditorObservation", command: "create", path: "/workspace/config.yaml", content: text("File created."), is_error: false }),
  action("e10", "call-5", 13, "terminal", { kind: "TerminalAction", command: "npm test" }, { command: "npm test" }, { security_risk: "HIGH" }),
  observation("e11", "call-5", "e10", 30, "terminal", { kind: "TerminalObservation", command: "npm test", content: text("1 test failed"), is_error: false, exit_code: 1, timeout: false }),
  { kind: "ConversationErrorEvent", id: "e12", timestamp: t(40), source: "environment", code: "MaxIterationsReached", detail: "The agent stopped after reaching its iteration limit." },
  { kind: "SomeFutureEvent", id: "e13", timestamp: t(41), source: "agent" },
];
