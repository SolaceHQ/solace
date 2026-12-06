"""A real Claude Agent SDK run (the SDK and its bundled Claude Code CLI), instrumented with
OpenInference, against a scripted Messages API stand-in (fake_messages_api.py; no key). The agent
uses built-in tools (Bash, Read; two reads in parallel) and a custom in-process MCP tool that fails."""
import asyncio, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from otlp_json import OtlpJsonFile
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.resources import Resource
from openinference.instrumentation.claude_agent_sdk import ClaudeAgentSDKInstrumentor

exp = OtlpJsonFile(sys.argv[1])
tp = TracerProvider(resource=Resource.create({"service.name": "deploy-triage-agent"}))
tp.add_span_processor(SimpleSpanProcessor(exp))
ClaudeAgentSDKInstrumentor().instrument(tracer_provider=tp)

from claude_agent_sdk import query, ClaudeAgentOptions, tool, create_sdk_mcp_server

@tool("lookup_deploy", "Look up the latest deploy of a service", {"service": str})
async def lookup_deploy(args):
    raise RuntimeError(f"deploy API returned 503 for {args['service']}")

async def main():
    opts = ClaudeAgentOptions(
        cwd=sys.argv[2],
        mcp_servers={"ops": create_sdk_mcp_server("ops", tools=[lookup_deploy])},
        allowed_tools=["Bash", "Read", "mcp__ops__lookup_deploy"],
        max_turns=8,
    )
    async for m in query(prompt="The checkout deploy is failing. Triage it.", options=opts):
        if type(m).__name__ == "ResultMessage":
            print("result:", getattr(m, "subtype", None), getattr(m, "result", None))

asyncio.run(main())
tp.force_flush(); exp.write()
