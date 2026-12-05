"""A real LangGraph ReAct agent, instrumented with OpenInference, with a scripted chat model (no LLM key)."""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from otlp_json import OtlpJsonFile
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.resources import Resource
from openinference.instrumentation.langchain import LangChainInstrumentor

exp = OtlpJsonFile(sys.argv[1])
tp = TracerProvider(resource=Resource.create({"service.name": "release-notes-agent"}))
tp.add_span_processor(SimpleSpanProcessor(exp))
LangChainInstrumentor().instrument(tracer_provider=tp)

from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.prebuilt import create_react_agent, ToolNode

@tool
def fetch_changelog(url: str) -> str:
    """Fetch a changelog over HTTP."""
    raise ConnectionError(f"connection refused: {url}")

@tool
def read_file(path: str) -> str:
    """Read a local file."""
    return open(path).read()[:200]

class Scripted(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kw): return self

script = [
    AIMessage(content="", tool_calls=[{"name": "fetch_changelog", "args": {"url": "http://127.0.0.1:9/CHANGELOG.md"}, "id": "call_1"}]),
    AIMessage(content="", tool_calls=[{"name": "fetch_changelog", "args": {"url": "http://127.0.0.1:9/CHANGELOG.md"}, "id": "call_2"}]),
    AIMessage(content="", tool_calls=[{"name": "read_file", "args": {"path": "/etc/hostname"}, "id": "call_3"}]),
    AIMessage(content="", tool_calls=[{"name": "read_file", "args": {"path": "/nonexistent/NOTES.md"}, "id": "call_4"}]),
    AIMessage(content="I could not fetch the changelog; release notes are incomplete."),
]
agent = create_react_agent(Scripted(responses=script), ToolNode([fetch_changelog, read_file], handle_tool_errors=True))
out = agent.invoke({"messages": [("user", "Write release notes for v2.3")]})
print(out["messages"][-1].content)
tp.force_flush(); exp.write()
