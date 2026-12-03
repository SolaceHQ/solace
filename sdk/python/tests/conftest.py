"""Test helpers: a fake ingest server that validates every request against the committed JSON Schema.

The schema (docs/ingest/solace.ingest.v1.schema.json) is generated from the server's contract
(src/lib/ingest/contract.ts) and drift-checked there, so a request that passes here is one the
server's validation accepts.
"""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import jsonschema
import pytest

REPO = Path(__file__).resolve().parents[3]
SCHEMA_PATH = REPO / "docs" / "ingest" / "solace.ingest.v1.schema.json"
EXAMPLES = REPO / "docs" / "ingest" / "examples"


def load_schema() -> Dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text())


Responder = Callable[[Dict[str, Any]], Tuple[int, Dict[str, Any], Dict[str, str]]]


def accept_all(body: Dict[str, Any]) -> Tuple[int, Dict[str, Any], Dict[str, str]]:
    return 200, {"schema": "solace.ingest.v1", "accepted": len(body["events"]), "duplicates": 0, "rejected": [], "min_flush_interval_ms": 10}, {}


class FakeIngest:
    def __init__(self) -> None:
        self.schema = load_schema()
        self.validator = jsonschema.Draft202012Validator(self.schema, format_checker=jsonschema.FormatChecker())
        self.requests: List[Dict[str, Any]] = []
        self.headers: List[Dict[str, str]] = []
        self.invalid: List[str] = []
        self.responders: List[Responder] = []  # used in order, then accept_all
        self.lock = threading.Lock()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a: Any) -> None:  # quiet
                pass

            def do_POST(self) -> None:
                n = int(self.headers.get("content-length", "0"))
                raw = self.rfile.read(n)
                body = json.loads(raw)
                errors = sorted(outer.validator.iter_errors(body), key=lambda e: list(e.path))
                with outer.lock:
                    outer.requests.append(body)
                    outer.headers.append({k.lower(): v for k, v in self.headers.items()})
                    outer.invalid.extend(f"{list(e.path)}: {e.message}" for e in errors)
                    responder = outer.responders.pop(0) if outer.responders else accept_all
                status, payload, extra = responder(body)
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                for k, v in extra.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def events(self) -> List[Dict[str, Any]]:
        return [e for r in self.requests for e in r["events"]]

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def server():
    s = FakeIngest()
    yield s
    s.close()
    assert not s.invalid, f"requests did not match solace.ingest.v1: {s.invalid}"


KEY = "solace_ik_" + "a" * 43


@pytest.fixture
def make_client(server):
    import solace_sdk

    made: List[solace_sdk.Client] = []

    def make(**opts: Any) -> "solace_sdk.Client":
        opts.setdefault("flush_interval", 0.05)
        c = solace_sdk.Client(KEY, server.url, **opts)
        made.append(c)
        return c

    yield make
    for c in made:
        if c.transport is not None:
            c.strict = False
            c.transport.close(0.5)


def error(code: str, status: int, retry_after: Optional[str] = None) -> Responder:
    def r(_: Dict[str, Any]):
        return status, {"error": {"code": code, "message": f"{code} for test"}}, ({"retry-after": retry_after} if retry_after else {})

    return r
