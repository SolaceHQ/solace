import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importExecutionFile, ImportError } from "./importFile";
import { buildReport } from "./normalized";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "./fixtures";

/**
 * The fixtures in __imports__ were produced by running real framework code with a scripted model
 * instead of an LLM: LangGraph 1.2 (OpenInference), the OpenAI Agents SDK 0.26 (its own tracing and
 * OpenInference), CrewAI 1.15 (OpenInference, function calling and text/ReAct agents), and the Claude
 * Agent SDK 0.2 with its bundled Claude Code CLI (OpenInference; a scripted Messages API stand-in). The scripts that produced them are next to them. Only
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

describe("OpenTelemetry (CrewAI + OpenInference, a two-agent crew)", () => {
  it("attributes each tool call to its agent and finds the unresolved failures", () => {
    const { format, runs, reports } = report("crewai.otlp.json");
    expect(format).toBe("opentelemetry");
    const r = reports[0];
    expect(runs[0].graph?.agents).toEqual(["Incident researcher", "Digest writer"]);
    const tools = r.timeline.filter((s) => s.type === "tool");
    expect(tools.map((s) => s.type === "tool" && `${s.actor}|${s.tool}:${s.status}`)).toEqual([
      "Incident researcher|fetch_status_page:failed",
      "Incident researcher|fetch_status_page:failed",
      "Incident researcher|search_incidents:succeeded",
      "Digest writer|save_digest:failed",
      "Digest writer|save_digest:succeeded",
    ]);
    expect(r.stats.retries).toBe(1);
    expect(r.findings.find((f) => f.category === "timeout")).toMatchObject({ rule: "unresolved-failure" });
    expect(r.limitations.join(" ")).toMatch(/no model-call spans/);
    expect(JSON.stringify(r)).not.toMatch(/Traceback|site-packages/);
  });

  it("a crew whose instrumentation recorded no tool calls says so instead of reporting a clean run", () => {
    const { reports } = report("crewai-react.otlp.json");
    expect(reports[0].stats.toolCalls).toBe(0);
    expect(reports[0].limitations.join(" ")).toMatch(/2 agent spans but no tool spans.*does not mean no tool failed/);
  });
});

describe("OpenTelemetry (Claude Agent SDK + OpenInference)", () => {
  it("reconstructs built-in and MCP tool calls, keeps the failing command's message, and detects parallel calls", () => {
    const { reports } = report("claude-agent-sdk.otlp.json");
    const r = reports[0];
    expect(r.conversation.executionStatus).toBe("completed");
    const tools = r.timeline.filter((s) => s.type === "tool");
    expect(tools.map((s) => s.type === "tool" && `${s.tool}:${s.status}`)).toEqual(["Bash:failed", "mcp__ops__lookup_deploy:failed", "Read:succeeded", "Read:succeeded"]);
    const bash = tools[0];
    expect(bash.type === "tool" && bash.failure).toMatch(/Exit code 1: cat: \/work\/deploy\/config.yaml: No such file/);
    expect(r.findings.find((f) => f.category === "not-found")).toBeTruthy();
    // The two reads were issued in one model turn and overlapped.
    expect(r.timeline.some((s) => s.type === "message" && /ran concurrently/.test(s.text))).toBe(true);
  });
});
