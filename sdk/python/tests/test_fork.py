"""Fork safety: a process forked with os.fork() (directly, or by multiprocessing, gunicorn, celery...)
must never deadlock on a lock some parent thread held at the time of the fork, never send the parent's
queued events a second time, and must deliver its own events under its own process id.

Every scenario runs in a fresh interpreter, and every child arms SIGALRM: a deadlock kills the child,
which the test sees as a non-zero exit status instead of a hung test run.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
import time
from collections import Counter
from pathlib import Path

import pytest

import solace_sdk as solace

from conftest import KEY, accept_all

pytestmark = pytest.mark.skipif(not hasattr(os, "fork"), reason="no os.fork on this platform")

SRC = str(Path(solace.__file__).parents[1])
PRELUDE = f"""
import json, logging, os, signal, sys, threading, time
sys.path.insert(0, {SRC!r})
import solace_sdk as solace
URL = sys.argv[1]
KEY = {KEY!r}
def child_guard(seconds=10):
    signal.alarm(seconds)  # a deadlocked child dies of SIGALRM instead of hanging the test
def wait_child(pid):
    _, status = os.waitpid(pid, 0)
    print("CHILD_STATUS", status, flush=True)
"""


def run_script(server, body: str, timeout: float = 40) -> list:
    code = PRELUDE + textwrap.dedent(body)
    p = subprocess.run([sys.executable, "-c", code, server.url], capture_output=True, text=True, timeout=timeout)
    assert p.returncode == 0, p.stderr[-2000:]
    lines = p.stdout.splitlines()
    statuses = [int(l.split()[1]) for l in lines if l.startswith("CHILD_STATUS")]
    assert statuses and all(s == 0 for s in statuses), (statuses, p.stderr[-2000:])
    return [l for l in lines if not l.startswith("CHILD_STATUS")]


def assert_no_duplicates(server):
    ids = Counter(e["event_id"] for e in server.events)
    assert not [i for i, n in ids.items() if n > 1], "an event was sent more than once"
    seqs = Counter((e["run_id"], e["seq"]) for e in server.events)
    assert not [k for k, n in seqs.items() if n > 1], "two events share a run and sequence number"


def runs_by_name(server):
    starts = {e["run_id"]: e["name"] for e in server.events if e["type"] == "run.start"}
    out = {}
    for e in server.events:
        out.setdefault(starts.get(e["run_id"], e["run_id"]), []).append(e)
    return out


def process_of(server, run_name):
    """The delivery.process_id of the requests that carried a run's events."""
    ids = set()
    for r in server.requests:
        names = {e.get("name") for e in r["events"] if e["type"] == "run.start"}
        if run_name in names:
            ids.add(r["delivery"]["process_id"])
    return ids


def test_child_delivers_its_own_events_and_never_resends_the_parents_queue(server):
    out = run_script(server, """
        c = solace.init(KEY, URL, flush_interval=60)  # nothing is sent before the fork: the queue is full
        with solace.run("parent-before") as r:
            with r.tool("t"):
                pass
        assert c.stats()["pending"] == 4
        parent_pid = c.process_id
        pid = os.fork()
        if pid == 0:
            child_guard()
            assert c.stats()["pending"] == 0, "the child inherited the parent's queue"
            assert c.process_id != parent_pid
            with solace.run("child"):
                pass
            print(json.dumps({"child": c.flush(5), "pid": c.process_id}), flush=True)
            os._exit(0)
        wait_child(pid)
        print(json.dumps({"parent": c.flush(5), "pid": c.process_id}), flush=True)
    """)
    child, parent = json.loads(out[0]), json.loads(out[1])
    assert child["child"] == {"delivered": 2, "pending": 0, "dropped": 0}
    assert parent["parent"] == {"delivered": 4, "pending": 0, "dropped": 0}
    assert_no_duplicates(server)
    runs = runs_by_name(server)
    assert len(runs["parent-before"]) == 4 and len(runs["child"]) == 2
    assert process_of(server, "child") == {child["pid"]} and process_of(server, "parent-before") == {parent["pid"]}
    assert child["pid"] != parent["pid"]


def test_fork_while_another_thread_holds_every_sdk_lock_does_not_deadlock_the_child(server):
    # The worst case for fork: a parent thread is inside the SDK, holding its locks, at the moment of fork.
    # The child inherits the locks in the held state, and the thread that would release them is gone.
    out = run_script(server, """
        import solace_sdk._client as core
        c = solace.init(KEY, URL, flush_interval=0.05)
        run = c.run("held").start()
        held, release = threading.Event(), threading.Event()
        def holder():
            with c.transport._lock, c._runs_lock, run._lock, core._client_lock:
                held.set()
                release.wait()
        t = threading.Thread(target=holder)
        t.start()
        held.wait()
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("child") as r:
                with r.tool("t"):
                    pass
            solace.get_client()  # takes the module lock
            print(json.dumps(c.flush(5)), flush=True)
            os._exit(0)
        release.set()
        t.join()
        wait_child(pid)
        run.end()
        c.flush(5)
    """)
    assert json.loads(out[0]) == {"delivered": 4, "pending": 0, "dropped": 0}
    assert len(runs_by_name(server)["child"]) == 4
    assert_no_duplicates(server)


def test_fork_while_the_sender_is_mid_request_neither_hangs_nor_double_counts(server):
    def slow(body):
        time.sleep(1.0)
        return accept_all(body)

    server.responders = [slow]
    out = run_script(server, """
        c = solace.init(KEY, URL, flush_interval=0.01)
        with solace.run("parent"):
            pass
        deadline = time.time() + 5
        while c.transport._inflight == 0 and time.time() < deadline:
            time.sleep(0.005)
        assert c.transport._inflight == 2, "the parent's batch should be on the wire"
        pid = os.fork()
        if pid == 0:
            child_guard()
            s = c.stats()
            assert s["pending"] == 0 and s["sent"] == 0 and s["queued"] == 0, s
            with solace.run("child"):
                pass
            print(json.dumps(c.flush(5)), flush=True)
            os._exit(0)
        wait_child(pid)
        print(json.dumps(c.flush(5)), flush=True)
    """)
    assert json.loads(out[0]) == {"delivered": 2, "pending": 0, "dropped": 0}
    assert json.loads(out[1]) == {"delivered": 2, "pending": 0, "dropped": 0}
    assert_no_duplicates(server)
    assert {n: len(v) for n, v in runs_by_name(server).items()} == {"parent": 2, "child": 2}


def test_a_run_started_before_the_fork_stays_the_parents(server):
    out = run_script(server, """
        logging.basicConfig(level=logging.WARNING, stream=sys.stdout, format="LOG %(message)s")
        c = solace.init(KEY, URL, flush_interval=0.05)
        run = c.run("shared").start()
        with run.tool("before-fork"):
            pass
        pid = os.fork()
        if pid == 0:
            child_guard()
            with run.tool("in-child"):  # not recorded: the run's sequence numbers belong to the parent
                pass
            run.error(message="child error")
            assert run.end("failed") is None  # only the parent can end it
            with solace.run("own"):
                pass
            print(json.dumps(c.flush(5)), flush=True)
            sys.stdout.flush()
            os._exit(0)
        wait_child(pid)
        with run.tool("after-fork"):
            pass
        run.end("succeeded")
        print(json.dumps(c.flush(5)), flush=True)
    """)
    logs = [l for l in out if l.startswith("LOG")]
    results = [json.loads(l) for l in out if l.startswith("{")]
    assert results[0] == {"delivered": 2, "pending": 0, "dropped": 0}  # the child's own run only
    assert len([l for l in logs if "started in another process" in l]) == 1  # logged once, not per event
    shared = runs_by_name(server)["shared"]
    assert [e["type"] for e in shared] == ["run.start", "tool.start", "tool.end", "tool.start", "tool.end", "run.end"]
    assert [e["seq"] for e in shared] == list(range(6))
    assert shared[-1]["status"] == "succeeded"
    assert not [e for e in shared if e.get("tool") == "in-child" or e["type"] == "error"]
    assert_no_duplicates(server)


def test_a_child_that_exits_normally_flushes_its_events_at_exit(server):
    run_script(server, """
        c = solace.init(KEY, URL, flush_interval=60)
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("exits-normally"):
                pass
            sys.exit(0)  # atexit shuts the client down and delivers what is queued
        wait_child(pid)
    """)
    assert len(runs_by_name(server)["exits-normally"]) == 2


def test_multiprocessing_fork_workers_each_deliver_their_runs_once(server):
    out = run_script(server, """
        import multiprocessing as mp
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        def work(i):
            signal.alarm(10)
            with solace.run(f"worker-{i}") as r:
                with r.tool("t"):
                    pass
            r = solace.flush(5)
            return r["delivered"], solace.stats()["process_id"]
        with mp.get_context("fork").Pool(4) as pool:
            results = pool.map(work, range(8))
        print(json.dumps(results), flush=True)
        print(json.dumps(c.flush(5)), flush=True)
        print("CHILD_STATUS 0")
    """, timeout=60)
    results = json.loads(out[0])
    assert all(d >= 4 for d, _ in results)
    assert_no_duplicates(server)
    runs = runs_by_name(server)
    assert {n: len(v) for n, v in runs.items() if n.startswith("worker-")} == {f"worker-{i}": 4 for i in range(8)}
    assert len(runs["parent"]) == 2
    worker_pids = {p for _, p in results}
    assert c_parent_pid(server) not in worker_pids


def c_parent_pid(server):
    (pid,) = process_of(server, "parent")
    return pid


def test_fork_after_close_stays_closed_and_quiet(server):
    out = run_script(server, """
        c = solace.init(KEY, URL, flush_interval=0.05)
        c.shutdown(1)
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("after-close"):
                pass
            print(json.dumps(c.stats()["dropped"]["shutdown"]), flush=True)
            os._exit(0)
        wait_child(pid)
    """)
    assert out[0] == "2"  # counted, not sent, and no sender thread was started
    assert "after-close" not in runs_by_name(server)
