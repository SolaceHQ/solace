import { describe, expect, it } from "vitest";
import { reconstructConversation } from "./reconstruct";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "./fixtures";
import type { ToolStep } from "./types";

const conv = { id: SAMPLE_CONVERSATION.id, title: SAMPLE_CONVERSATION.title, executionStatus: "error", model: null, repository: null, createdAt: null, updatedAt: null };
const run = (events = SAMPLE_EVENTS, truncated = false) => reconstructConversation(conv, events, { truncated, fetchedAt: "2026-11-30T00:00:00.000Z" });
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

  it("marks retries of the same tool on the same target", () => {
    const t = tools(run());
    expect(t[2].retryOf).toBe("call-2");
    expect(t[3].retryOf).toBe("call-3");
    expect(t[0].retryOf).toBeNull();
  });

  it("produces findings from explicit rules, each naming its evidence, most severe first", () => {
    const r = run();
    expect(r.findings.map((f) => [f.rule, f.severity])).toEqual([
      ["execution-error", "high"],
      ["unrecovered-failure", "medium"], // npm test exited 1 and was never re-run successfully
      ["high-risk-action", "medium"],
      ["recovered-retry", "low"],
      ["recovered-retry", "low"],
    ]);
    for (const f of r.findings) {
      expect(f.events.length).toBeGreaterThan(0);
      expect(f.steps.length).toBeGreaterThan(0);
    }
    const err = r.findings[0];
    expect(err.detail).toBe("MaxIterationsReached: The agent stopped after reaching its iteration limit.");
    expect(err.events).toEqual(["e12"]);
  });

  it("three failures of one tool are a repeated-failure signal", () => {
    const fail = (n: number) => [
      { kind: "ActionEvent", id: `a${n}`, timestamp: `2026-01-01T00:00:0${n}Z`, tool_name: "terminal", tool_call_id: `c${n}`, tool_call: { arguments: "{}" }, action: { command: `cmd${n}` } },
      { kind: "ObservationEvent", id: `o${n}`, timestamp: `2026-01-01T00:00:0${n}Z`, tool_name: "terminal", tool_call_id: `c${n}`, observation: { content: [], is_error: true } },
    ];
    const r = run([...fail(1), ...fail(2), ...fail(3)]);
    expect(r.findings[0]).toMatchObject({ rule: "repeated-failure", severity: "high", title: "Repeated terminal failures" });
  });

  it("rejected actions, agent errors and calls without results are all reported, never assumed to succeed", () => {
    const r = run([
      { kind: "ActionEvent", id: "a1", tool_name: "terminal", tool_call_id: "c1", action: { command: "rm -rf /" } },
      { kind: "UserRejectObservation", id: "r1", tool_name: "terminal", tool_call_id: "c1", action_id: "a1", rejection_reason: "Too dangerous", rejection_source: "user" },
      { kind: "ActionEvent", id: "a2", tool_name: "browser", tool_call_id: "c2", action: {} },
      { kind: "AgentErrorEvent", id: "x2", tool_name: "browser", tool_call_id: "c2", error: "Tool not available" },
      { kind: "ActionEvent", id: "a3", tool_name: "terminal", tool_call_id: "c3", action: { command: "sleep 1000" } },
    ]);
    const t = tools(r);
    expect(t.map((s) => s.status)).toEqual(["rejected", "failed", "no-result"]);
    expect(t[0].failure).toBe("Rejected by the user: Too dangerous");
    expect(t[1].failure).toBe("Agent error: Tool not available");
    expect(r.findings.map((f) => f.rule)).toEqual(expect.arrayContaining(["rejected-action", "unrecovered-failure", "missing-result"]));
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
