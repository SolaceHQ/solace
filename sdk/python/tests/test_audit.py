"""Audit regressions: the SDK never breaks the agent, keeps events correctly associated and ordered,
and makes every loss observable."""
from __future__ import annotations

import asyncio
import logging
import subprocess
import sys
import threading
import time

import pytest

import solace_sdk as solace

from conftest import KEY, error


class BadRepr:
    def __repr__(self) -> str:
        raise RuntimeError("repr exploded")


def _by_type(server, t):
    return [e for e in server.events if e["type"] == t]


# ---------------------------------------------------------------- never break the agent


def test_unrepresentable_inputs_and_outputs_never_raise(server, make_client):
    c = make_client(capture_content=True)
    with c.run("r") as run:
        with run.tool("t", input=BadRepr()) as call:
            call.set_output(BadRepr())
    c.flush(5)
    start, end = _by_type(server, "tool.start")[0], _by_type(server, "tool.end")[0]
    assert start["input"] == "<unrepresentable BadRepr>" and "fingerprint" not in start
    assert end["output"] == "<unrepresentable BadRepr>" and end["status"] == "succeeded"


def test_a_failing_custom_redactor_withholds_the_text_and_never_raises(server, make_client, caplog):
    def broken(_: str) -> str:
        raise ValueError("bug in my redactor")

    c = make_client(capture_content=True, redactors=[broken])
    with caplog.at_level(logging.WARNING, logger="solace"):
        with c.run("named run") as run:
            with run.tool("t", input={"password": "x"}) as call:
                call.set_output("secret output")
    c.flush(5)
    assert _by_type(server, "tool.start")[0]["input"] == "[WITHHELD: redactor failed]"
    assert _by_type(server, "tool.end")[0]["output"] == "[WITHHELD: redactor failed]"
    assert "secret output" not in str(server.requests)
    assert caplog.text.count("custom redactor raised ValueError") == 1


def test_async_tools_are_awaited_timed_and_failures_recorded(server, make_client):
    c = make_client(capture_content=True)

    @solace.tool(kind="http")
    async def fetch(url: str) -> str:
        await asyncio.sleep(0.05)
        if "bad" in url:
            raise ConnectionError("down")
        return "ok-body"

    async def agent() -> None:
        with c.run("async run") as run:
            assert solace.current_run() is run
            assert await fetch("https://good") == "ok-body"
            with pytest.raises(ConnectionError):
                await fetch("https://bad")
            # contextvars propagate into tasks started inside the run
            results = await asyncio.gather(fetch("https://good"), fetch("https://good"))
            assert results == ["ok-body", "ok-body"]

    asyncio.run(agent())
    c.flush(5)
    ends = _by_type(server, "tool.end")
    starts = {e["span_id"]: e for e in _by_type(server, "tool.start")}
    assert [e["status"] for e in ends].count("succeeded") == 3
    failed = [e for e in ends if e["status"] == "failed"]
    assert len(failed) == 1 and failed[0]["error"]["type"] == "ConnectionError"
    assert all(e["output"] == "ok-body" for e in ends if e["status"] == "succeeded")
    for e in ends:  # each end is at least the awaited 50 ms after its start: the coroutine really ran inside the call
        assert _ts(e["ts"]) - _ts(starts[e["span_id"]]["ts"]) >= 0.04


def _ts(s: str) -> float:
    from datetime import datetime

    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").timestamp()


# ---------------------------------------------------------------- association and ordering


def test_runs_carry_their_agent_model_tags_and_id(server, make_client):
    c = make_client(agent="default-agent")
    with c.run("a", model="m-1", tags={"Env": "staging", "repo": "billing"}, run_id="run_custom_0001"):
        pass
    with c.run("b", agent="other-agent"):
        pass
    c.flush(5)
    a, b = _by_type(server, "run.start")
    assert a["run_id"] == "run_custom_0001" and a["agent"] == "default-agent" and a["model"] == "m-1"
    assert a["tags"] == {"env": "staging", "repo": "billing"}
    assert b["agent"] == "other-agent" and b["run_id"] != a["run_id"]
    assert {e["run_id"] for e in server.events} == {a["run_id"], b["run_id"]}


def test_concurrent_threads_keep_events_in_their_own_run_with_gapless_sequences(server, make_client):
    c = make_client(max_batch=7)  # many small batches

    def worker(i: int) -> None:
        with c.run(f"run {i}") as run:
            inner = []
            for _ in range(5):  # tool calls of one run from several threads at once
                t = threading.Thread(target=lambda: run.tool("t").__enter__().__exit__(None, None, None))
                inner.append(t)
                t.start()
            for t in inner:
                t.join()

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert c.flush(10)["pending"] == 0
    runs = {}
    for e in server.events:
        runs.setdefault(e["run_id"], []).append(e)
    assert len(runs) == 6
    for evs in runs.values():
        assert sorted(e["seq"] for e in evs) == list(range(12))  # start + 5x(start,end) + end, no gaps, no repeats
        assert len({e["event_id"] for e in evs}) == 12
        spans = [e["span_id"] for e in evs if e["type"] == "tool.start"]
        assert len(set(spans)) == 5 and sorted(spans) == sorted(e["span_id"] for e in evs if e["type"] == "tool.end")
    assert len(server.requests) > 1 and all(len(r["events"]) <= 7 for r in server.requests)


def test_events_are_sent_in_order_and_a_run_ends_exactly_once(server, make_client):
    c = make_client(max_batch=3)
    run = c.run("r").start()
    for _ in range(4):
        with run.tool("t"):
            pass
    ends = [threading.Thread(target=run.end, args=("failed",)) for _ in range(8)]
    for t in ends:
        t.start()
    for t in ends:
        t.join()
    c.flush(5)
    assert [e["seq"] for e in server.events] == list(range(10))
    assert len(_by_type(server, "run.end")) == 1


def test_oversize_batches_are_split_in_order(server, make_client):
    def too_large_once(body):
        return (413, {"error": {"code": "PAYLOAD_TOO_LARGE", "message": "x"}}, {}) if len(body["events"]) > 2 else (200, {"schema": "solace.ingest.v1", "accepted": len(body["events"]), "duplicates": 0, "rejected": [], "min_flush_interval_ms": 10}, {})

    server.responders = [too_large_once, too_large_once, too_large_once, too_large_once, too_large_once]
    c = make_client()
    with c.run("r") as run:
        with run.tool("t"):
            pass
    assert c.flush(5) == {"delivered": 4, "pending": 0, "dropped": 0}
    delivered = [e["seq"] for r in server.requests if len(r["events"]) <= 2 for e in r["events"]]
    assert delivered == [0, 1, 2, 3]


# ---------------------------------------------------------------- observability


def test_flush_timeout_reports_what_is_still_pending(server, make_client):
    def slow(body):
        time.sleep(0.6)
        return 200, {"schema": "solace.ingest.v1", "accepted": len(body["events"]), "duplicates": 0, "rejected": [], "min_flush_interval_ms": 10}, {}

    server.responders = [slow]
    c = make_client()
    with c.run("r"):
        pass
    r = c.flush(0.1)
    assert r["pending"] == 2 and r["delivered"] == 0
    assert c.flush(5) == {"delivered": 2, "pending": 0, "dropped": 0}


def test_every_drop_reason_is_counted_in_stats_and_reported_to_the_server(server, make_client):
    server.responders = [error("INTERNAL", 500, "0.01")]
    c = make_client(max_retries=0)
    with c.run("r"):
        pass
    c.flush(5)
    with c.run("r2"):
        pass
    c.flush(5)
    s = c.stats()
    assert set(s["dropped"]) == set(solace.DROP_REASONS)
    assert s["dropped"]["retries_exhausted"] == 2 and s["dropped_total"] == 2
    assert server.requests[-1]["delivery"]["dropped"] == {"retries_exhausted": 2}
    assert server.requests[-1]["delivery"]["sent_events"] == 0


def test_a_forked_child_does_not_send_but_reports_its_loss(server, tmp_path):
    """After fork the child has no sender thread: its events are counted as dropped at shutdown, not lost silently."""
    if not hasattr(__import__("os"), "fork"):
        pytest.skip("no fork on this platform")
    script = tmp_path / "fork.py"
    script.write_text(
        "import json, os, sys\n"
        "sys.path.insert(0, sys.argv[2])\n"
        "import solace_sdk as solace\n"
        f"c = solace.init({KEY!r}, sys.argv[1], flush_interval=0.05)\n"
        "pid = os.fork()\n"
        "if pid == 0:\n"
        "    with solace.run('child'):\n        pass\n"
        "    print(json.dumps(c.flush(1)), flush=True)\n"
        "    print(json.dumps(c.stats()['pending']), flush=True)\n"
        "    os._exit(0)\n"
        "os.waitpid(pid, 0)\n"
    )
    src = str(__import__("pathlib").Path(solace.__file__).parents[1])
    out = subprocess.run([sys.executable, str(script), server.url, src], capture_output=True, text=True, timeout=30).stdout.split("\n")
    assert out[0] == '{"delivered": 0, "pending": 2, "dropped": 0}'  # visible as pending, not reported as delivered
    assert not any(e.get("name") == "child" for e in server.events)
