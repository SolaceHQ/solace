"""What the SDK sends: event shapes, ordering, run completion, fingerprints, content capture."""
from __future__ import annotations

import json
import subprocess
import sys

import jsonschema
import pytest

import solace_sdk as solace

from conftest import EXAMPLES, load_schema


def kinds(events):
    return [e["type"] for e in events]


def test_shared_examples_match_the_committed_schema():
    v = jsonschema.Draft202012Validator(load_schema(), format_checker=jsonschema.FormatChecker())
    files = sorted(EXAMPLES.glob("*.json"))
    assert files
    for f in files:
        assert not list(v.iter_errors(json.loads(f.read_text()))), f.name


def test_a_successful_run(server, make_client):
    c = make_client()
    with c.run("fix tests", agent="builder", model="m-1", tags={"Env": "ci", "Bad Key!": "x"}) as run:
        with run.tool("pytest", kind="shell", target="pytest -q") as call:
            call.set_exit_code(0)
    assert c.flush(5)["pending"] == 0
    ev = server.events
    assert kinds(ev) == ["run.start", "tool.start", "tool.end", "run.end"]
    assert [e["seq"] for e in ev] == [0, 1, 2, 3]
    assert len({e["event_id"] for e in ev}) == 4 and {e["run_id"] for e in ev} == {run.id}
    assert ev[0]["name"] == "fix tests" and ev[0]["agent"] == "builder" and ev[0]["tags"] == {"env": "ci", "bad_key_": "x"}
    assert ev[2]["status"] == "succeeded" and ev[2]["exit_code"] == 0
    assert ev[3] == {**ev[3], "status": "succeeded", "dropped": 0}
    assert server.headers[0]["authorization"].startswith("Bearer solace_ik_")
    assert server.requests[0]["capture"] == {"inputs": False, "outputs": False, "errors": False, "messages": False}
    assert server.requests[0]["delivery"]["process_id"] == c.process_id


def test_exceptions_mark_the_call_and_the_run_failed_with_type_and_errno_code(server, make_client):
    c = make_client()
    with pytest.raises(PermissionError):
        with c.run("write config") as run:
            with run.tool("write_file", kind="file", target="/etc/app.yaml"):
                raise PermissionError(13, "Permission denied: '/etc/app.yaml'")
    c.flush(5)
    end_tool, end_run = server.events[2], server.events[3]
    assert end_tool["status"] == "failed" and end_tool["error"] == {"type": "PermissionError", "code": "EACCES"}
    assert end_run["status"] == "failed" and end_run["error"] == {"type": "PermissionError", "code": "EACCES"}


def test_non_zero_exit_and_timeout_fail_the_call_without_an_exception(server, make_client):
    c = make_client()
    with c.run("r") as run:
        with run.tool("bash", kind="shell") as a:
            a.set_exit_code(2)
        with run.tool("bash", kind="shell") as b:
            b.set_timed_out()
        with run.tool("deploy") as d:
            d.reject("policy", "production is frozen")
    c.flush(5)
    ends = [e for e in server.events if e["type"] == "tool.end"]
    assert [(e["status"], e.get("exit_code"), e.get("timed_out"), e.get("rejected_by")) for e in ends] == [
        ("failed", 2, None, None),
        ("failed", None, True, None),
        ("rejected", None, None, "policy"),
    ]
    assert "error" not in ends[2]  # the reason is content (errors not captured)


def test_cancelled_and_first_end_wins(server, make_client):
    c = make_client()
    with pytest.raises(KeyboardInterrupt):
        with c.run("r"):
            raise KeyboardInterrupt()
    r2 = c.run("manual").start()
    r2.end("failed", error_type="Crash")
    r2.end("succeeded")  # ignored
    c.flush(5)
    ends = [e for e in server.events if e["type"] == "run.end"]
    assert [e["status"] for e in ends] == ["cancelled", "failed"]
    assert ends[1]["error"] == {"type": "Crash"}


def test_fingerprints_recognise_repeats_without_sending_content(server, make_client):
    c = make_client()
    with c.run("r") as run:
        for target in ("make build", "make build", "make test"):
            with run.tool("bash", kind="shell", target=target):
                pass
        with run.tool("noop"):
            pass
    c.flush(5)
    starts = [e for e in server.events if e["type"] == "tool.start"]
    fp = [s.get("fingerprint") for s in starts]
    assert fp[0] == fp[1] != fp[2] and fp[3] is None
    assert all("target" not in s and "input" not in s for s in starts)
    assert "make build" not in json.dumps(server.requests)


def test_fingerprints_differ_between_runs(server, make_client):
    c = make_client()
    fps = []
    for _ in range(2):
        with c.run("r") as run:
            with run.tool("bash", kind="shell", target="make build"):
                pass
    c.flush(5)
    fps = [e["fingerprint"] for e in server.events if e["type"] == "tool.start"]
    assert fps[0] != fps[1]


def test_content_capture_is_off_by_default(server, make_client):
    c = make_client()
    with pytest.raises(ValueError):
        with c.run("r") as run:
            run.message("user", "please deploy with password hunter2")
            run.error(RuntimeError("db at 10.0.0.5 refused"))
            with run.tool("http", kind="http", target="https://api.example/x", input={"q": "secret plan"}) as call:
                call.set_output("customer list")
                raise ValueError("bad customer id 42")
    c.flush(5)
    text = json.dumps(server.requests)
    for leaked in ("hunter2", "10.0.0.5", "api.example", "secret plan", "customer list", "customer id 42"):
        assert leaked not in text
    assert "message" not in kinds(server.events)
    assert server.events[1] == {**server.events[1], "type": "error", "error": {"type": "RuntimeError"}}


def test_opt_in_capture_is_redacted_and_per_call_opt_out_works(server, make_client):
    c = make_client(capture_content=True)
    with c.run("r") as run:
        run.message("user", "use token=abc123def456 please")
        with run.tool("http", kind="http", target="https://user:pw123@api.example/x", input={"api_key": "zzz"}) as call:
            call.set_output("Authorization: Bearer abcdefghijklmnop")
        with run.tool("secret_tool", input="very private", capture_content=False) as call:
            call.set_output("also private")
        with pytest.raises(OSError):
            with run.tool("read") as call:
                raise FileNotFoundError(2, "No such file: /home/me/.aws/credentials")
    c.flush(5)
    ev = server.events
    msg = next(e for e in ev if e["type"] == "message")
    assert msg["text"] == "use token=[REDACTED] please"
    start = next(e for e in ev if e["type"] == "tool.start" and e["tool"] == "http")
    assert start["target"] == "https://user:[REDACTED]@api.example/x"
    assert "zzz" not in start["input"] and "[REDACTED]" in start["input"]
    out = next(e for e in ev if e["type"] == "tool.end" and e["span_id"] == start["span_id"])
    assert out["output"] == "Authorization: Bearer [REDACTED]"
    assert "very private" not in json.dumps(server.requests) and "also private" not in json.dumps(server.requests)
    err = [e for e in ev if e["type"] == "tool.end"][-1]["error"]
    assert err["type"] == "FileNotFoundError" and err["code"] == "ENOENT" and "credentials" in err["message"]
    assert server.requests[0]["capture"] == {"inputs": True, "outputs": True, "errors": True, "messages": True}


def test_capture_categories_and_long_content(server, make_client):
    with pytest.raises(ValueError):
        make_client(capture={"inputs", "thoughts"})
    c = make_client(capture={"outputs"}, max_content_chars=300)
    with c.run("r") as run:
        run.message("assistant", "not sent: messages are not captured")
        with run.tool("t", input="not sent") as call:
            call.set_output("x" * 1_000)
    c.flush(5)
    end = next(e for e in server.events if e["type"] == "tool.end")
    assert len(end["output"]) == 300 and end["output"].endswith("more characters]")
    assert "input" not in next(e for e in server.events if e["type"] == "tool.start")
    assert "message" not in kinds(server.events)


def test_decorator_records_calls_of_the_current_run_only(server, make_client):
    c = make_client()

    @solace.tool(kind="http")
    def fetch(url):
        return f"got {url}"

    assert fetch("outside") == "got outside"  # no run: not recorded
    with c.run("r"):
        assert fetch("a") == "got a"
        assert fetch("a") == "got a"
    c.flush(5)
    starts = [e for e in server.events if e["type"] == "tool.start"]
    assert [s["tool"] for s in starts] == ["fetch", "fetch"]
    assert starts[0]["fingerprint"] == starts[1]["fingerprint"]


def test_module_level_api_and_no_key(monkeypatch, server):
    monkeypatch.delenv("SOLACE_INGEST_KEY", raising=False)
    c = solace.init(endpoint=server.url, flush_interval=0.05)
    assert c.enabled is False and solace.stats()["enabled"] is False
    with solace.run("ignored") as run:
        run.message("user", "x")
    assert solace.flush() == {"delivered": 0, "pending": 0, "dropped": 0}
    monkeypatch.setenv("SOLACE_INGEST_KEY", "solace_ik_" + "b" * 43)
    monkeypatch.setenv("SOLACE_ENDPOINT", server.url)
    solace.init(flush_interval=0.05)
    with solace.run("sent") as run:
        assert solace.current_run() is run
    assert solace.current_run() is None
    assert solace.shutdown()["pending"] == 0
    assert kinds(server.events) == ["run.start", "run.end"]


def test_sdk_has_no_runtime_dependencies():
    """No declared dependency, and importing the SDK loads only the standard library (no agent framework)."""
    import re
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    pyproject = (root / "pyproject.toml").read_text()
    assert re.search(r"^dependencies = \[\]$", pyproject, re.M)
    # Every version, 3.9 included: a newly imported module must be built in or live in the interpreter's
    # standard library directory (not site-packages). On 3.10+ also check sys.stdlib_module_names.
    code = (
        "import os, sys, sysconfig\n"
        "paths = sysconfig.get_paths(); std = [os.path.realpath(paths[k]) for k in ('stdlib', 'platstdlib')]\n"
        "site = [os.path.realpath(paths[k]) for k in ('purelib', 'platlib')]\n"
        "before = set(sys.modules); sys.path.insert(0, sys.argv[1]); import solace_sdk\n"
        "def is_std(name):\n"
        "    m = sys.modules.get(name)\n"
        "    f = getattr(m, '__file__', None)\n"
        "    if name in sys.builtin_module_names or f is None:\n"
        "        return True\n"
        "    f = os.path.realpath(f)\n"
        "    return any(f.startswith(d + os.sep) for d in std) and not any(f.startswith(d + os.sep) for d in site)\n"
        "new = {m.split('.')[0] for m in set(sys.modules) - before} - {'solace_sdk'}\n"
        "bad = sorted(m for m in new if not is_std(m))\n"
        "if hasattr(sys, 'stdlib_module_names'):\n"
        "    bad += sorted(m for m in new if m not in sys.stdlib_module_names)\n"
        "print(bad)"
    )
    out = subprocess.run([sys.executable, "-I", "-c", code, str(root / "src")], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"
