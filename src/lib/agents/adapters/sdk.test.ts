import { describe, expect, it } from "vitest";
import { buildReport } from "../normalized";
import { normalizeSdk, type SdkRunMeta, type StoredSdkEvent } from "./sdk";
import type { IngestEvent } from "../../ingest/contract";
import type { ToolStep } from "../types";

const T0 = Date.UTC(2026, 11, 1, 12);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let n = 0;
const ev = (x: Partial<IngestEvent> & { type: IngestEvent["type"] }, s: number): StoredSdkEvent => ({
  event: { event_id: `e${n++}`.padEnd(8, "0"), run_id: "r", seq: s, ts: at(s), ...x } as IngestEvent,
  receivedAt: at(s + 1),
});
const meta = (over: Partial<SdkRunMeta> = {}): SdkRunMeta => ({
  runId: "r",
  name: "demo",
  agent: null,
  model: null,
  capture: { inputs: false, outputs: false, errors: false, messages: false },
  endEventId: null,
  endDropped: null,
  conflictingEnds: 0,
  lateEvents: 0,
  lastReceivedAt: at(100),
  ...over,
});
const opts = { fetchedAt: at(200), now: T0 + 200_000, staleRunMinutes: 60, skewMinutes: 5 };
const report = (m: SdkRunMeta, events: StoredSdkEvent[]) => buildReport(normalizeSdk(m, events, opts));
const call = (span: string, end: Partial<Extract<IngestEvent, { type: "tool.end" }>>, s: number, start: Partial<Extract<IngestEvent, { type: "tool.start" }>> = {}) => [
  ev({ type: "tool.start", span_id: span, tool: start.tool ?? "op", ...start }, s),
  ev({ type: "tool.end", span_id: span, status: "failed", ...end } as Partial<IngestEvent> & { type: "tool.end" }, s + 1),
];
const steps = (r: ReturnType<typeof report>) => r.timeline.filter((x): x is ToolStep => x.type === "tool");

describe("SDK adapter: failures in the analysis' phrases, from recorded fields only", () => {
  it("exit codes, timeouts, rejections and error types", () => {
    const r = report(meta(), [
      ...call("a", { exit_code: 2 }, 0, { kind: "shell" }),
      ...call("b", { timed_out: true }, 2, { kind: "shell" }),
      ...call("c", { timed_out: true }, 4),
      ...call("d", { status: "rejected", rejected_by: "policy" }, 6),
      ...call("e", { status: "rejected", rejected_by: "user", error: { message: "not on main" } }, 8),
      ...call("f", { error: { type: "PermissionError", code: "EACCES" } }, 10),
      ...call("g", { error: { type: "ValueError" } }, 12),
      ...call("h", {}, 14),
    ]);
    expect(steps(r).map((s) => s.failure)).toEqual([
      "Command exited with code 2",
      "Command timed out",
      "Call timed out",
      "Blocked by a policy: no reason given",
      "Rejected by the user: not on main",
      "Tool reported an error: PermissionError EACCES (permission denied)",
      "Tool reported an error: ValueError",
      "Tool reported an error",
    ]);
    const cats = Object.fromEntries(r.findings.flatMap((f) => f.steps.map((s) => [s, f.category])));
    expect([cats.a, cats.b, cats.c, cats.d, cats.f, cats.g]).toEqual(["command-failed", "timeout", "timeout", "rejected", "permission", "tool-error"]);
  });

  it("a generic error type is never mapped to a category it does not name", () => {
    const r = report(meta(), call("x", { error: { type: "ConnectionError" } }, 0));
    expect(steps(r)[0].failure).toBe("Tool reported an error: ConnectionError");
    expect(r.findings[0].category).toBe("tool-error");
  });

  it("with captured content, shell test commands and messages are used as for OpenHands", () => {
    const m = meta({ capture: { inputs: true, outputs: true, errors: true, messages: true } });
    const r = report(m, [...call("t", { exit_code: 1, output: "3 failed, 9 passed" }, 0, { kind: "shell", tool: "bash", target: "pytest -q" }), ev({ type: "message", role: "assistant", text: "tests fail" }, 2)]);
    expect(r.findings[0]).toMatchObject({ category: "test-failure", confidence: "high" });
    expect(r.timeline.at(-1)).toMatchObject({ type: "message", role: "assistant", text: "tests fail" });
    const text = r.limitations.join(" ");
    expect(text).toContain("redacted in two passes");
    expect(text).toContain("by the SDK before sending");
    expect(text).toContain("again by the Solace server before storing");
    expect(text).toContain("Solace cannot confirm what the SDK removed");
    expect(text).toContain("neither pass is a guarantee");
    expect(text).not.toMatch(/guaranteed to|fully redacted|verified redaction/i);
  });

  it("only kind=shell steps count as shell commands", () => {
    const r = report(meta(), call("t", { exit_code: 1 }, 0, { kind: "function", tool: "bash", target: "pytest" }));
    expect(r.findings[0].category).toBe("command-failed");
  });
});

describe("SDK adapter: run outcome and what the record shows", () => {
  it("run.end failed with an error ends the run; message not captured is said so", () => {
    const end = ev({ type: "run.end", status: "failed", error: { type: "RuntimeError" } }, 1);
    const r = report(meta({ endEventId: end.event.event_id }), [ev({ type: "run.start", name: "demo" }, 0), end]);
    expect(r.outcome).toMatchObject({ status: "failed", text: "The run ended with an error (RuntimeError)." });
    expect(r.timeline[0]).toMatchObject({ type: "error", role: "run", text: "RuntimeError: message not captured" });
  });

  it("cancelled is a failed status; succeeded with no failures is completed", () => {
    const c = ev({ type: "run.end", status: "cancelled" }, 0);
    expect(report(meta({ endEventId: c.event.event_id }), [c]).outcome?.status).toBe("failed");
    const s = ev({ type: "run.end", status: "succeeded" }, 2);
    expect(report(meta({ endEventId: s.event.event_id }), [...call("a", { status: "succeeded" }, 0), s]).outcome?.status).toBe("completed");
  });

  it("only the recorded first run.end is used", () => {
    const first = ev({ type: "run.end", status: "succeeded" }, 0);
    const second = ev({ type: "run.end", status: "failed", error: { type: "Boom" } }, 1);
    const r = report(meta({ endEventId: first.event.event_id, conflictingEnds: 1 }), [first, second]);
    expect(r.conversation.executionStatus).toBe("succeeded");
    expect(r.timeline).toHaveLength(0);
  });

  it("non-fatal errors are timeline notes; fatal ones end the run", () => {
    const r1 = report(meta(), [ev({ type: "error", error: { type: "Warn" } }, 0)]);
    expect(r1.outcome?.status).toBe("unknown");
    const r2 = report(meta(), [ev({ type: "error", error: { type: "OOM" }, fatal: true }, 0)]);
    expect(r2.outcome?.status).toBe("failed");
  });

  it("orders by seq, keeps results without calls visible, and flags clock skew", () => {
    const late = ev({ type: "tool.end", span_id: "nope", status: "succeeded" }, 0);
    const skewed: StoredSdkEvent = { ...ev({ type: "message", role: "user", text: "hi" }, 1), receivedAt: at(-3600) };
    const r = report(meta(), [skewed, late]);
    expect(r.timeline.map((t) => t.type)).toEqual(["error", "message"]);
    expect(r.timeline[0]).toMatchObject({ role: "tool.end", text: expect.stringContaining("not in the received events") });
    expect(r.limitations.join(" ")).toContain("ahead of Solace's clock");
  });

  it("states missing ends, drops, gaps, duplicates, conflicts and late events", () => {
    const events = [ev({ type: "run.start", name: "x" }, 0), ev({ type: "message", role: "user", text: "a" }, 3), ev({ type: "message", role: "user", text: "b" }, 3)];
    const text = report(meta({ endDropped: 4, conflictingEnds: 2, lateEvents: 1, lastReceivedAt: at(-7200) }), events).limitations.join(" ");
    expect(text).toContain("No run end event was received, and no event has arrived for over an hour");
    expect(text).toContain("The SDK reported 4 events of this run dropped before delivery.");
    expect(text).toContain("2 events never arrived (missing sequence numbers 1–2)");
    expect(text).toContain("1 event reused a sequence number");
    expect(text).toContain("2 further run end events were received and ignored");
    expect(text).toContain("Updated with 1 event received after the run's end.");
  });

  it("reports are deterministic", () => {
    const events = [ev({ type: "run.start", name: "x" }, 0), ...call("a", { exit_code: 1 }, 1, { kind: "shell" })];
    const a = JSON.stringify(report(meta(), events));
    expect(JSON.stringify(report(meta(), [...events].reverse()))).toBe(a);
  });
});
