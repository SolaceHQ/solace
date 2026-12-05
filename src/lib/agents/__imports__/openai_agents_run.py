"""A real OpenAI Agents SDK run (triage -> handoff -> billing agent) with a scripted model (no API key).
Writes the SDK's own trace export (JSON) and the same run as OTLP/JSON via OpenInference."""
import sys, os, json, asyncio, itertools
sys.path.insert(0, os.path.dirname(__file__))
from otlp_json import OtlpJsonFile
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.resources import Resource
from openinference.instrumentation.openai_agents import OpenAIAgentsInstrumentor

native_path, otlp_path = sys.argv[1], sys.argv[2]
exp = OtlpJsonFile(otlp_path)
tp = TracerProvider(resource=Resource.create({"service.name": "support-desk"}))
tp.add_span_processor(SimpleSpanProcessor(exp))

from agents import Agent, Runner, function_tool, set_trace_processors, add_trace_processor
from agents.tracing import TracingProcessor
from agents.models.interface import Model
from agents.items import ModelResponse
from agents.usage import Usage
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

class Export(TracingProcessor):
    def __init__(self): self.traces, self.spans = [], []
    def on_trace_start(self, t): pass
    def on_trace_end(self, t): self.traces.append(t.export())
    def on_span_start(self, s): pass
    def on_span_end(self, s): self.spans.append(s.export())
    def shutdown(self): pass
    def force_flush(self): pass
native = Export()
set_trace_processors([native])  # nothing is sent to OpenAI
OpenAIAgentsInstrumentor().instrument(tracer_provider=tp)
from agents.tracing import get_trace_provider
add_trace_processor(native)

ids = itertools.count(1)
def call(name, args): n = next(ids); return ResponseFunctionToolCall(type="function_call", id=f"fc_{n}", call_id=f"call_{n}", name=name, arguments=json.dumps(args), status="completed")
def say(text): return ResponseOutputMessage(type="message", id=f"msg_{next(ids)}", role="assistant", status="completed", content=[ResponseOutputText(type="output_text", text=text, annotations=[])])

class Scripted(Model):
    def __init__(self, turns): self.turns = iter(turns)
    async def get_response(self, *a, **k): return ModelResponse(output=[next(self.turns)], usage=Usage(requests=1, input_tokens=50, output_tokens=10, total_tokens=60), response_id=None)
    def stream_response(self, *a, **k): raise NotImplementedError

@function_tool
def lookup_invoice(invoice_id: str) -> str:
    """Look up an invoice."""
    if invoice_id == "INV-404": raise LookupError("invoice INV-404 not found")
    return json.dumps({"id": invoice_id, "amount": 120, "status": "paid"})

@function_tool
def issue_refund(invoice_id: str, amount: int) -> str:
    """Refund an invoice."""
    raise PermissionError("refunds above 100 need approval")

billing = Agent(name="Billing agent", instructions="Handle billing.", tools=[lookup_invoice, issue_refund],
                model=Scripted([call("lookup_invoice", {"invoice_id": "INV-404"}), call("lookup_invoice", {"invoice_id": "INV-1042"}),
                                call("issue_refund", {"invoice_id": "INV-1042", "amount": 120}), call("issue_refund", {"invoice_id": "INV-1042", "amount": 120}),
                                say("I could not issue the refund: it needs approval.")]))
triage = Agent(name="Triage agent", instructions="Route the request.", handoffs=[billing],
               model=Scripted([call("transfer_to_billing_agent", {})]))

async def main():
    r = await Runner.run(triage, "Refund invoice INV-1042 please")
    print("final:", r.final_output)
asyncio.run(main())
tp.force_flush(); exp.write()
json.dump({"traces": native.traces, "spans": native.spans}, open(native_path, "w"), indent=1)
