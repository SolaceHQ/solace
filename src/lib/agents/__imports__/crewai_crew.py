"""A real two-agent CrewAI crew (researcher -> writer), instrumented with OpenInference, with a
scripted LLM (no LLM key). The researcher's fetch fails twice, then it falls back to a search; the writer's first
save is refused. Usage: crewai_crew.py OUT.json [native|react]. With "react" the model answers in
CrewAI's text (ReAct) format; with "native" (default) it uses function calling."""
import os, sys
os.environ.setdefault("CREWAI_DISABLE_TELEMETRY", "true")
os.environ.setdefault("CREWAI_TRACING_ENABLED", "false")
sys.path.insert(0, os.path.dirname(__file__))
from otlp_json import OtlpJsonFile
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.resources import Resource
from openinference.instrumentation.crewai import CrewAIInstrumentor

exp = OtlpJsonFile(sys.argv[1])
tp = TracerProvider(resource=Resource.create({"service.name": "incident-digest-crew"}))
tp.add_span_processor(SimpleSpanProcessor(exp))
CrewAIInstrumentor().instrument(tracer_provider=tp)

from crewai import Agent, Crew, Task, Process
from crewai.llms.base_llm import BaseLLM
from crewai.tools import tool

@tool("fetch_status_page")
def fetch_status_page(url: str) -> str:
    """Fetch a public status page."""
    raise TimeoutError(f"timed out after 10s fetching {url}")

@tool("search_incidents")
def search_incidents(query: str) -> str:
    """Search the incident tracker."""
    return "INC-4121 (resolved): elevated 502s on api gateway, 14:02-14:31 UTC; INC-4122 (open): queue backlog"

@tool("save_digest")
def save_digest(path: str, text: str) -> str:
    """Save the digest to a file."""
    if not path.startswith("/tmp/"):
        raise PermissionError(f"write outside /tmp refused: {path}")
    return f"saved {len(text)} bytes to {path}"

import json
def call(i, name, **args): return [{"id": f"call_{i}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]
MODE = sys.argv[2] if len(sys.argv) > 2 else "native"
def react(name, **args): return f"Thought: next step.\nAction: {name}\nAction Input: {json.dumps(args)}"
NATIVE = {
    "Incident researcher": [
        call(1, "fetch_status_page", url="https://status.example.com"),
        call(2, "fetch_status_page", url="https://status.example.com"),
        call(3, "search_incidents", query="last 24h"),
        "INC-4121 resolved (502s, 29 min); INC-4122 open (queue backlog). Status page unreachable.",
    ],
    "Digest writer": [
        call(4, "save_digest", path="/srv/digests/today.md", text="INC-4121 resolved; INC-4122 open"),
        call(5, "save_digest", path="/tmp/digest.md", text="INC-4121 resolved; INC-4122 open"),
        "Digest saved to /tmp/digest.md.",
    ],
}
REACT = {role: [react(c[0]["function"]["name"], **json.loads(c[0]["function"]["arguments"])) if isinstance(c, list) else f"Thought: I now know the final answer\nFinal Answer: {c}" for c in steps] for role, steps in NATIVE.items()}
SCRIPTS = NATIVE if MODE == "native" else REACT

class ScriptedLLM(BaseLLM):
    def __init__(self, **kw):
        super().__init__(model="scripted-model", **kw)
    def call(self, messages, tools=None, callbacks=None, available_functions=None, from_task=None, from_agent=None, response_model=None):
        role = getattr(from_agent, "role", None)
        return SCRIPTS[role].pop(0)
    def supports_function_calling(self): return MODE == "native"
    def supports_stop_words(self): return True
    def get_context_window_size(self): return 8192

llm = ScriptedLLM()
researcher = Agent(role="Incident researcher", goal="Find today's incidents", backstory="SRE on call", tools=[fetch_status_page, search_incidents], llm=llm, verbose=False, max_iter=6)
writer = Agent(role="Digest writer", goal="Write and save the incident digest", backstory="Technical writer", tools=[save_digest], llm=llm, verbose=False, max_iter=6)
t1 = Task(description="List today's incidents.", expected_output="A list of incidents", agent=researcher)
t2 = Task(description="Write a short digest and save it.", expected_output="Where the digest was saved", agent=writer)
out = Crew(agents=[researcher, writer], tasks=[t1, t2], process=Process.sequential, verbose=False).kickoff()
print(out)
tp.force_flush(); exp.write()
