"""Write finished OTel spans as OTLP/JSON (the format the OpenTelemetry Collector's file exporter writes)."""
import json
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

def _val(v):
    if isinstance(v, bool): return {"boolValue": v}
    if isinstance(v, int): return {"intValue": str(v)}
    if isinstance(v, float): return {"doubleValue": v}
    if isinstance(v, (list, tuple)): return {"arrayValue": {"values": [_val(x) for x in v]}}
    return {"stringValue": str(v)}

def _attrs(a): return [{"key": k, "value": _val(v)} for k, v in (a or {}).items()]

class OtlpJsonFile(SpanExporter):
    def __init__(self, path): self.path, self.spans = path, []
    def export(self, spans): self.spans.extend(spans); return SpanExportResult.SUCCESS
    def write(self):
        by_scope = {}
        res = None
        for s in self.spans:
            res = s.resource
            by_scope.setdefault((s.instrumentation_scope.name, s.instrumentation_scope.version), []).append({
                "traceId": format(s.context.trace_id, "032x"), "spanId": format(s.context.span_id, "016x"),
                **({"parentSpanId": format(s.parent.span_id, "016x")} if s.parent else {}),
                "name": s.name, "kind": int(s.kind.value) + 1,
                "startTimeUnixNano": str(s.start_time), "endTimeUnixNano": str(s.end_time),
                "attributes": _attrs(s.attributes),
                "events": [{"timeUnixNano": str(e.timestamp), "name": e.name, "attributes": _attrs(e.attributes)} for e in s.events],
                "status": {"code": {"UNSET": 0, "OK": 1, "ERROR": 2}[s.status.status_code.name], **({"message": s.status.description} if s.status.description else {})},
            })
        doc = {"resourceSpans": [{"resource": {"attributes": _attrs(res.attributes if res else {})},
               "scopeSpans": [{"scope": {"name": n, "version": v or ""}, "spans": sp} for (n, v), sp in by_scope.items()]}]}
        json.dump(doc, open(self.path, "w"), indent=1)
    def shutdown(self): pass
