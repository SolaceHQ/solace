"""A scripted stand-in for the Messages API (streaming), so the real Claude Agent SDK and its bundled
CLI run end to end without a key. Requests that offer tools get the next scripted turn; any other
request (titles, summaries) gets a short text answer. Listens on 127.0.0.1 only."""
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TURNS = [
    [("tool_use", "Bash", {"command": "cat /work/deploy/config.yaml", "description": "Read deploy config"})],
    [("tool_use", "mcp__ops__lookup_deploy", {"service": "checkout"})],
    [("tool_use", "Read", {"file_path": sys.argv[2] + "/runbook.md"}), ("tool_use", "Read", {"file_path": sys.argv[2] + "/oncall.md"})],
    [("text", "The deploy config is missing and the deploy lookup failed; per the runbook, roll back checkout and page the on-call owner.")],
]
state = {"turn": 0, "log": open(sys.argv[3], "w")}

def sse(w, event, data):
    w.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_HEAD(self): self.send_response(200); self.end_headers()
    def do_GET(self):
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(b"{}")
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        state["log"].write(json.dumps({"path": self.path, "tools": len(body.get("tools") or []), "stream": body.get("stream"), "model": body.get("model")}) + "\n"); state["log"].flush()
        if "count_tokens" in self.path:
            self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(b'{"input_tokens": 100}'); return
        main = bool(body.get("tools")) and any(t.get("name") == "Bash" for t in body["tools"])
        if main and state["turn"] < len(TURNS):
            blocks = TURNS[state["turn"]]; state["turn"] += 1
        else:
            blocks = [("text", "OK")]
        model = body.get("model", "claude-scripted")
        stop = "tool_use" if any(b[0] == "tool_use" for b in blocks) else "end_turn"
        if not body.get("stream"):
            content = [{"type": "text", "text": b[1]} if b[0] == "text" else {"type": "tool_use", "id": f"toolu_{state['turn']}_{i}", "name": b[1], "input": b[2]} for i, b in enumerate(blocks)]
            out = {"id": "msg_scripted", "type": "message", "role": "assistant", "model": model, "content": content, "stop_reason": stop, "stop_sequence": None, "usage": {"input_tokens": 50, "output_tokens": 20}}
            self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(json.dumps(out).encode()); return
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.end_headers()
        w = self.wfile
        sse(w, "message_start", {"type": "message_start", "message": {"id": f"msg_{state['turn']}", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 50, "output_tokens": 1}}})
        for i, b in enumerate(blocks):
            if b[0] == "text":
                sse(w, "content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                sse(w, "content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": b[1]}})
            else:
                sse(w, "content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": f"toolu_{state['turn']}_{i}", "name": b[1], "input": {}}})
                sse(w, "content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": json.dumps(b[2])}})
            sse(w, "content_block_stop", {"type": "content_block_stop", "index": i})
        sse(w, "message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 20}})
        sse(w, "message_stop", {"type": "message_stop"})
        w.flush()

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
