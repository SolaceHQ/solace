import { describe, expect, it } from "vitest";
import { buildReport, clipText, msOf, type NormalizedRun } from "./normalized";
import { normalizeOpenHands, OPENHANDS_PROFILE } from "./adapters/openhands";
import { reconstructConversation } from "./reconstruct";
import type { AnalysisProfile } from "./analysis";
import type { NoteStep, ToolStep } from "./types";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "./fixtures";

/**
 * The source-independent layer: buildReport() works from a NormalizedRun alone, and the conventions
 * that differ between sources come only from the adapter's AnalysisProfile, never from OpenHands names.
 */
const step = (seq: number, tool: string, target: string | null, status: ToolStep["status"], extra: Partial<ToolStep> = {}): ToolStep => ({
  type: "tool",
  id: `s${seq}`,
  seq,
  tool,
  label: target ? `${tool}: ${target}` : tool,
  target,
  input: target,
  output: null,
  startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq * 2)).toISOString(),
  finishedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq * 2 + 1)).toISOString(),
  durationMs: 1000,
  status,
  failure: status === "failed" ? "Command exited with code 1" : null,
  retryOf: null,
  riskFlag: null,
  actionEventId: `e${seq}a`,
  resultEventId: `e${seq}r`,
  ...extra,
});

/** A profile for a hypothetical source whose shell tool is "shell" and whose run errors use role "run". */
const OTHER: AnalysisProfile = {
  isShellStep: (s) => s.tool === "shell",
  isRunError: (n) => n.type === "error" && n.role === "run",
  isFailedStatus: (status) => status === "crashed",
  hasEnded: (status) => status !== null,
  runNoun: "run",
};

const run = (steps: ToolStep[], notes: NoteStep[] = [], status: string | null = "done", profile: AnalysisProfile = OTHER): NormalizedRun => ({
  framework: "openhands",
  conversation: { id: "r1", title: null, executionStatus: status, model: null, repository: null, createdAt: null, updatedAt: null },
  steps,
  notes,
  eventCount: steps.length * 2 + notes.length,
  unknownEventKinds: [],
  limitations: ["Source limitation."],
  profile,
  fetchedAt: "2026-01-01T00:00:00.000Z",
});

describe("normalised run -> report (source-independent)", () => {
  it("the OpenHands entry point is exactly the adapter followed by buildReport", () => {
    const c = SAMPLE_CONVERSATION;
    const conv = { id: c.id, title: c.title, executionStatus: c.execution_status, model: null, repository: null, createdAt: null, updatedAt: null };
    const opts = { truncated: false, fetchedAt: c.updated_at };
    expect(JSON.stringify(reconstructConversation(conv, SAMPLE_EVENTS, opts))).toBe(JSON.stringify(buildReport(normalizeOpenHands(conv, SAMPLE_EVENTS, opts))));
  });

  it("which calls are shell commands comes from the profile, not from the tool name 'terminal'", () => {
    const failingTests = [step(0, "shell", "pytest", "failed", { output: "2 failed" })];
    expect(buildReport(run(failingTests)).findings[0].category).toBe("test-failure");
    // The same call under the OpenHands profile is not a shell step ("shell" is not "terminal"): a plain command failure.
    expect(buildReport(run(failingTests.map((s) => ({ ...s })), [], "done", OPENHANDS_PROFILE))).toMatchObject({ findings: [{ category: "command-failed" }] });
  });

  it("which notes end the run and which statuses mean failure come from the profile", () => {
    const crash: NoteStep = { type: "error", id: "n1", seq: 1, at: null, role: "run", text: "OOM: killed", eventId: "e-n1" };
    expect(buildReport(run([step(0, "shell", "ls", "succeeded")], [crash])).outcome?.status).toBe("failed");
    expect(buildReport(run([step(0, "shell", "ls", "succeeded")], [{ ...crash, role: "conversation" }])).outcome?.status).toBe("completed");
    expect(buildReport(run([step(0, "shell", "ls", "succeeded")], [], "crashed")).outcome?.status).toBe("failed");
    expect(buildReport(run([step(0, "shell", "ls", "succeeded")], [], "error")).outcome?.status).toBe("completed");
  });

  it("orders steps by seq whatever order the adapter returns them in, and computes stats", () => {
    const r = buildReport(run([step(2, "shell", "b", "succeeded"), step(0, "shell", "a", "failed"), step(1, "http", null, "succeeded")]));
    expect(r.timeline.map((s) => s.seq)).toEqual([0, 1, 2]);
    expect(r.stats).toMatchObject({ events: 6, toolCalls: 3, failures: 1, durationMs: 5000, unknownEventKinds: [] });
    expect(r.limitations).toEqual(["Source limitation."]);
  });

  it("retries are inferred the same way for any source", () => {
    const r = buildReport(run([step(0, "http", "GET /x", "failed"), step(1, "http", "GET /x", "failed"), step(2, "http", "GET /x", "succeeded")]));
    expect(r.timeline.map((s) => (s.type === "tool" ? s.retryOf : null))).toEqual([null, "s0", "s1"]);
    expect(r.findings[0]).toMatchObject({ rule: "recovered-failure", recovery: "blind-retry" });
  });

  it("shared helpers: clipping says how much was cut; unparseable timestamps are null", () => {
    expect(clipText("a".repeat(2_003))).toMatch(/… \(3 more characters\)$/);
    expect(clipText("short")).toBe("short");
    expect(clipText(null)).toBeNull();
    expect(msOf("2026-01-01T00:00:00Z")).toBe(Date.UTC(2026, 0, 1));
    expect(msOf("not a date")).toBeNull();
    expect(msOf(null)).toBeNull();
  });
});
