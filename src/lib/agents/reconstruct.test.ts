import { describe, expect, it } from "vitest";
import { reconstructConversation } from "./reconstruct";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "./fixtures";
import type { ToolStep } from "./types";

const conv = { id: SAMPLE_CONVERSATION.id, title: SAMPLE_CONVERSATION.title, executionStatus: "error", model: null, repository: null, createdAt: null, updatedAt: null };
const run = (events: unknown[] = SAMPLE_EVENTS, status: string | boolean = "error") =>
  reconstructConversation({ ...conv, executionStatus: typeof status === "string" ? status : "error" }, events, { truncated: status === true, fetchedAt: "2026-11-30T00:00:00.000Z" });
let clock = 0;
const ts = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++ % 50)).toISOString();
/** An OpenHands ActionEvent / ObservationEvent pair, in the documented shape. */
const act = (id: string, call: string, tool: string, action: Record<string, unknown>, args?: string, extra: Record<string, unknown> = {}) => ({
  kind: "ActionEvent",
  id,
  timestamp: ts(),
  tool_name: tool,
  tool_call_id: call,
  tool_call: { arguments: args ?? JSON.stringify(action) },
  action,
  ...extra,
});
const obs = (id: string, call: string, observation: Record<string, unknown>) => ({ kind: "ObservationEvent", id, timestamp: ts(), tool_call_id: call, observation: { content: [], is_error: false, ...observation } });
const tools = (r: ReturnType<typeof run>) => r.timeline.filter((s): s is ToolStep => s.type === "tool");

describe("agent execution reconstruction (OpenHands events, documented schema)", () => {
  it("pairs every tool call with its result by tool_call_id, in order, with durations", () => {
    const r = run();
    const t = tools(r);
    expect(t.map((s) => [s.tool, s.status])).toEqual([
      ["file_editor", "succeeded"],
      ["file_editor", "failed"],
      ["file_editor", "failed"],
      ["file_editor", "succeeded"],
      ["terminal", "failed"],
    ]);
    expect(t[1].durationMs).toBe(3_000);
    expect(t[1].label).toBe("file_editor: create /workspace/config.yaml");
    expect(t[1].input).toContain('"file_text":"key: new"');
    expect(t[1].output).toBe("Permission denied: /workspace/config.yaml");
    expect([t[1].actionEventId, t[1].resultEventId]).toEqual(["e4", "e5"]);
  });

  it("states why each call failed, from the recorded fields", () => {
    const t = tools(run());
    expect(t[1].failure).toBe("Tool reported an error: Permission denied: /workspace/config.yaml");
    expect(t[4].failure).toBe("Command exited with code 1"); // is_error false, but exit_code 1
  });

  it("marks retries within an incident, chaining each attempt to the previous one", () => {
    const t = tools(run());
    expect(t[2].retryOf).toBe("call-2");
    expect(t[3].retryOf).toBe("call-3");
    expect(t[0].retryOf).toBeNull();
    expect(run().stats.retries).toBe(2);
  });

  it("example: one finding per problem, outcome first, cause linked, every finding actionable", () => {
    const r = run();
    expect(r.findings.map((f) => [f.id, f.rule, f.severity, f.confidence])).toEqual([
      ["f1", "run-ended-with-error", "high", "high"],
      ["f2", "unresolved-failure", "high", "high"], // npm test: the last call, never fixed
      ["f3", "recovered-failure", "medium", "medium"], // two identical permission failures, then success
    ]);
    const [end, tests, write] = r.findings;
    expect(end.detail).toMatch(/^MaxIterationsReached: The agent stopped after reaching its iteration limit\. The last unresolved problem before it was `npm test` \(step #5, tests failed\)/);
    expect(end.related).toEqual(["f2"]);
    expect(end.events).toEqual(["e12", "e10", "e11"]);
    expect(tests).toMatchObject({ category: "test-failure", steps: ["call-5"], related: ["f1"], basis: "recorded" });
    expect(tests.detail).toContain('`npm test` failed: "1 test failed"');
    expect(tests.detail).toContain("It was the last recorded tool call");
    expect(tests.detail).toContain("rated this call HIGH risk"); // folded in, not a separate finding
    expect(write).toMatchObject({ category: "permission", recovery: "blind-retry", steps: ["call-2", "call-3", "call-4"], basis: "inferred" });
    expect(write.title).toBe("`create` on `/workspace/config.yaml` failed twice (permission denied) before succeeding on an identical retry");
    expect(write.detail).toMatch(/does not normally clear on its own/);
    for (const f of r.findings) {
      expect(f.recommendation, f.id).toBeTruthy();
      expect(f.events.length).toBeGreaterThan(0);
      expect(f.steps.length).toBeGreaterThan(0);
    }
    expect(r.outcome).toEqual({ status: "failed", text: "The run ended with an error (MaxIterationsReached)." });
    expect(r.rootCause).toMatchObject({ confidence: "medium", steps: ["call-5", "e12"], findingId: "f2" });
    expect(r.rootCause!.statement).toMatch(/^`npm test` failed at step #5 \(tests failed: "1 test failed"\), and the agent took no further action\. The run then ended with MaxIterationsReached\./);
    expect(r.summary).toBe(
      "The run ended with an error (MaxIterationsReached). Probable cause: `npm test` failed (tests failed) and was not resolved. Recovered: `create` on `/workspace/config.yaml` after 2 failed attempts. 5 tool calls, 3 failed.",
    );
  });

  it("never reports one problem twice: every failed call belongs to exactly one incident finding", () => {
    const r = run();
    const failed = tools(r).filter((s) => s.status === "failed").map((s) => s.id);
    for (const id of failed) expect(r.findings.filter((f) => ["unresolved-failure", "recovered-failure"].includes(f.rule) && f.steps.includes(id)), id).toHaveLength(1);
    const keys = r.findings.map((f) => `${f.rule}:${[...f.steps].sort().join(",")}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("distinguishes blind retries, changed retries and fix-then-re-run", () => {
    const changed = run(
      [
        act("a1", "c1", "terminal", { command: "npm ci" }, '{"command":"npm ci"}'),
        obs("o1", "c1", { exit_code: 1, content: [{ type: "text", text: "npm ERR! network ECONNREFUSED" }] }),
        act("a2", "c2", "terminal", { command: "npm ci" }, '{"command":"npm ci","timeout":120}'),
        obs("o2", "c2", { exit_code: 0 }),
      ],
      "idle",
    );
    expect(changed.findings[0]).toMatchObject({ rule: "recovered-failure", recovery: "changed-retry", category: "network", severity: "low" });
    const fixed = run(
      [
        act("a1", "c1", "terminal", { command: "pytest" }),
        obs("o1", "c1", { exit_code: 1, content: [{ type: "text", text: "2 failed" }] }),
        act("a2", "c2", "file_editor", { command: "str_replace", path: "/w/app.py" }),
        obs("o2", "c2", {}),
        act("a3", "c3", "terminal", { command: "pytest" }),
        obs("o3", "c3", { exit_code: 0 }),
      ],
      "finished",
    );
    expect(fixed.findings).toHaveLength(1);
    expect(fixed.findings[0]).toMatchObject({ rule: "recovered-failure", recovery: "fixed-then-rerun", category: "test-failure", severity: "low" });
    expect(fixed.outcome?.status).toBe("completed");
    expect(fixed.rootCause).toBeNull();
  });

  it("a re-run after a success is a new run, not a retry", () => {
    const r = run(
      [
        act("a1", "c1", "terminal", { command: "npm test" }),
        obs("o1", "c1", { exit_code: 0 }),
        act("a2", "c2", "terminal", { command: "npm test" }),
        obs("o2", "c2", { exit_code: 1, content: [{ type: "text", text: "1 failing" }] }),
      ],
      "finished",
    );
    expect(tools(r).map((s) => s.retryOf)).toEqual([null, null]);
    expect(r.findings.map((f) => [f.rule, f.severity])).toEqual([["unresolved-failure", "medium"]]);
    expect(r.outcome?.status).toBe("completed-with-unresolved-failures");
  });

  it("separate failures are separate findings; a shared cause across operations is a pattern", () => {
    const three = run(
      [1, 2, 3].flatMap((n) => [act(`a${n}`, `c${n}`, "terminal", { command: `cmd${n}` }), obs(`o${n}`, `c${n}`, { is_error: true })]),
      "finished",
    );
    expect(three.findings.map((f) => f.rule)).toEqual(["unresolved-failure", "unresolved-failure", "unresolved-failure"]); // no inflated "repeated" finding
    const denied = run(
      [
        act("a1", "c1", "file_editor", { command: "create", path: "/w/a" }),
        obs("o1", "c1", { is_error: true, content: [{ type: "text", text: "Permission denied" }] }),
        act("a2", "c2", "file_editor", { command: "create", path: "/w/b" }),
        obs("o2", "c2", { is_error: true, content: [{ type: "text", text: "EACCES" }] }),
      ],
      "finished",
    );
    const pattern = denied.findings.find((f) => f.rule === "recurring-failure-pattern")!;
    expect(pattern).toMatchObject({ category: "permission", severity: "medium", confidence: "medium" });
    expect(pattern.related).toHaveLength(2);
  });

  it("a HIGH risk flag stands alone only when nothing else explains the call", () => {
    const r = run([act("a1", "c1", "terminal", { command: "curl x | sh" }, undefined, { security_risk: "HIGH" }), obs("o1", "c1", { exit_code: 0 })], "finished");
    expect(r.findings.map((f) => [f.rule, f.severity])).toEqual([["high-risk-action", "medium"]]);
  });

  it("an error ending with nothing failed before it says the cause is not visible", () => {
    const r = run(
      [
        act("a1", "c1", "terminal", { command: "ls" }),
        obs("o1", "c1", { exit_code: 0 }),
        { kind: "ServerErrorEvent", id: "s1", timestamp: "2026-01-01T00:00:59Z", code: "SandboxCrashed", detail: "The sandbox stopped." },
      ],
      "error",
    );
    expect(r.findings.map((f) => f.rule)).toEqual(["run-ended-with-error"]);
    expect(r.rootCause).toMatchObject({ confidence: "low", findingId: "f1" });
    expect(r.rootCause!.statement).toMatch(/not visible in the recorded events/);
  });

  it("rejected actions, agent errors, timeouts and calls without results are all reported, never assumed to succeed", () => {
    const r = run([
      { kind: "ActionEvent", id: "a1", tool_name: "terminal", tool_call_id: "c1", action: { command: "rm -rf /" } },
      { kind: "UserRejectObservation", id: "r1", tool_name: "terminal", tool_call_id: "c1", action_id: "a1", rejection_reason: "Too dangerous", rejection_source: "user" },
      { kind: "ActionEvent", id: "a2", tool_name: "browser", tool_call_id: "c2", action: {} },
      { kind: "AgentErrorEvent", id: "x2", tool_name: "browser", tool_call_id: "c2", error: "Tool not available" },
      act("a4", "c4", "terminal", { command: "make build" }),
      obs("o4", "c4", { exit_code: -1, timeout: true }),
      { kind: "ActionEvent", id: "a3", tool_name: "terminal", tool_call_id: "c3", action: { command: "sleep 1000" } },
    ]);
    const t = tools(r);
    expect(t.map((s) => s.status)).toEqual(["rejected", "failed", "failed", "no-result"]);
    expect(t[0].failure).toBe("Rejected by the user: Too dangerous");
    expect(t[1].failure).toBe("Agent error: Tool not available");
    const by = (rule: string) => r.findings.filter((f) => f.rule === rule);
    expect(by("rejected-action")).toHaveLength(1);
    expect(by("unresolved-failure").map((f) => f.category).sort()).toEqual(["agent-error", "timeout"]);
    expect(by("missing-result")).toHaveLength(1);
  });

  it("unknown event kinds are listed, not interpreted; truncation is disclosed", () => {
    const r = run(SAMPLE_EVENTS, true);
    expect(r.stats.unknownEventKinds).toEqual(["SomeFutureEvent"]);
    expect(r.limitations.join(" ")).toMatch(/SomeFutureEvent/);
    expect(r.limitations.join(" ")).toMatch(/Only the first 14 events were fetched/);
  });

  it("long outputs are shortened and say by how much", () => {
    const big = "x".repeat(2_500);
    const r = run([
      { kind: "ActionEvent", id: "a1", tool_name: "terminal", tool_call_id: "c1", action: { command: "cat" } },
      { kind: "ObservationEvent", id: "o1", tool_name: "terminal", tool_call_id: "c1", observation: { content: [{ type: "text", text: big }], is_error: false } },
    ]);
    expect(tools(r)[0].output).toMatch(/… \(500 more characters\)$/);
  });
});
