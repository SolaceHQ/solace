import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importExecutionFile, ImportError } from "./importFile";
import { buildReport } from "./normalized";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "./fixtures";

/**
 * The fixtures in __imports__ were produced by running real framework code (LangGraph 1.2 with the
 * OpenInference instrumentor, and the OpenAI Agents SDK 0.26 with its own tracing and OpenInference),
 * with a scripted model instead of an LLM. The scripts that produced them are next to them. Only
 * local file paths in stack traces were shortened.
 */
const fixture = (f: string) => readFileSync(join(__dirname, "__imports__", f), "utf8");
const AT = "2026-12-05T00:00:00.000Z";
const report = (f: string) => {
  const { format, runs } = importExecutionFile(f, fixture(f), AT);
  return { format, runs, reports: runs.map(buildReport) };
};

describe("OpenTelemetry (LangGraph + OpenInference)", () => {
  it("reconstructs tool calls, failures, the recovery pattern and the agent from real spans", () => {
    const { format, reports } = report("langgraph.otlp.json");
    expect(format).toBe("opentelemetry");
    expect(reports).toHaveLength(1);
    const r = reports[0];
    expect(r.framework).toBe("opentelemetry");
    expect(r.conversation.executionStatus).toBe("completed");
    const tools = r.timeline.filter((s) => s.type === "tool" && s.tool !== "model call");
    expect(tools.map((s) => s.type === "tool" && `${s.tool}:${s.status}`)).toEqual(["fetch_changelog:failed", "fetch_changelog:failed", "read_file:succeeded", "read_file:failed"]);
    const fetches = tools.filter((s) => s.type === "tool" && s.tool === "fetch_changelog");
    expect(fetches[1].type === "tool" && fetches[1].retryOf).toBe(fetches[0].id);
    expect(r.findings.find((f) => f.category === "network")).toMatchObject({ rule: "unresolved-failure" });
    expect(r.findings.find((f) => f.category === "not-found")).toBeTruthy();
    expect(r.stats.toolCalls).toBe(4); // model calls are counted in the limitations, not as steps
    expect(r.limitations.join(" ")).toMatch(/5 succeeded/);
    // No stack traces or local paths in what is kept.
    expect(JSON.stringify(r)).not.toMatch(/Traceback|site-packages/);
  });
});

describe("OpenAI Agents SDK", () => {
  it("native export: handoff, actors, the blind retry and the SDK's redacted error details", () => {
    const { format, reports, runs } = report("openai-agents.trace.json");
    expect(format).toBe("openai-agents");
    const r = reports[0];
    expect(r.conversation.title).toBe("Agent workflow");
    expect(r.conversation.agent).toBe("Triage agent, Billing agent");
    expect(runs[0].graph?.handoffs).toEqual([expect.objectContaining({ from: "Triage agent", to: "Billing agent" })]);
    const tools = r.timeline.filter((s) => s.type === "tool");
    expect(tools.map((s) => s.type === "tool" && `${s.actor}:${s.tool}:${s.status}`)).toEqual([
      "Billing agent:lookup_invoice:failed",
      "Billing agent:lookup_invoice:succeeded",
      "Billing agent:issue_refund:failed",
      "Billing agent:issue_refund:failed",
    ]);
    const refund = r.findings.find((f) => f.rule === "unresolved-failure");
    expect(refund?.recovery ?? null).toBeNull();
    expect(r.limitations.join(" ")).toMatch(/redacted tool error details/);
  });

  it("the same run through OpenTelemetry agrees on the calls and their outcomes", () => {
    const native = report("openai-agents.trace.json").reports[0];
    const otel = report("openai-agents.otlp.json").reports[0];
    const calls = (r: typeof native) => r.timeline.filter((s) => s.type === "tool" && s.tool !== "model call").map((s) => s.type === "tool" && `${s.tool}:${s.status}`);
    expect(calls(otel)).toEqual(calls(native));
    expect(otel.timeline.some((s) => s.type === "message" && s.role === "handoff")).toBe(true);
  });
});

describe("OpenHands events and format detection", () => {
  it("imports an OpenHands events file; the final status is unknown without the conversation record", () => {
    const bare = importExecutionFile("events.json", JSON.stringify(SAMPLE_EVENTS), AT);
    expect(bare.format).toBe("openhands");
    const r = buildReport(bare.runs[0]);
    expect(r.limitations.join(" ")).toMatch(/not read from OpenHands/);
    const withConv = buildReport(importExecutionFile("c.json", JSON.stringify({ conversation: SAMPLE_CONVERSATION, events: SAMPLE_EVENTS }), AT).runs[0]);
    expect(withConv.outcome?.status).toBe("failed");
  });

  it("refuses unknown, empty and malformed files", () => {
    expect(() => importExecutionFile("x.json", "{\"hello\":1}", AT)).toThrow(ImportError);
    expect(() => importExecutionFile("x.json", "", AT)).toThrow(/empty/);
    expect(() => importExecutionFile("x.json", "{\nnot json", AT)).toThrow(/neither JSON/);
    expect(() => importExecutionFile("x.json", JSON.stringify({ resourceSpans: [] }), AT)).toThrow(/no executions/);
  });

  it("redacts secrets in imported text", () => {
    const doc = { resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: "t" }, spans: [
      { traceId: "a".repeat(32), spanId: "b".repeat(16), name: "call_api", startTimeUnixNano: "1", endTimeUnixNano: "2", status: { code: 2, message: "401 for Bearer abcdefghijklmnop" },
        attributes: [{ key: "openinference.span.kind", value: { stringValue: "TOOL" } }, { key: "input.value", value: { stringValue: "{\"api_key\": \"sk-proj-abcdefghijklmnopqrstuvwx\"}" } }] },
    ] }] }] };
    const out = JSON.stringify(buildReport(importExecutionFile("t.json", JSON.stringify(doc), AT).runs[0]));
    expect(out).not.toMatch(/abcdefghijklmnop/);
    expect(out).toMatch(/\[REDACTED\]/);
  });
});
