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


def run_script(server, body: str, timeout: float = 40, prefix: str = "") -> list:
    """`prefix` runs before the SDK is imported."""
    code = textwrap.dedent(prefix) + PRELUDE + textwrap.dedent(body)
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


# Holds the import of encodings.idna open on any thread but the main thread, until `gate` is set: the
# module is then in sys.modules, half-initialised, with its import lock held. This stages, deterministically,
# what timing used to make intermittent: the sender thread's first request (socket.getaddrinfo imports the
# codec lazily) in progress at the moment of a fork.
GATED_IDNA_IMPORT = """
import importlib.abc, importlib.machinery, sys, threading
STAGEABLE = "encodings.idna" not in sys.modules
started, gate = threading.Event(), threading.Event()
class _GatedIdna(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        if name != "encodings.idna" or threading.current_thread() is threading.main_thread():
            return None
        spec = importlib.machinery.PathFinder.find_spec(name, path)
        real = spec.loader.exec_module
        def exec_module(module):
            started.set()
            gate.wait(10)
            real(module)
        spec.loader.exec_module = exec_module
        return spec
sys.meta_path.insert(0, _GatedIdna())
"""


def test_fork_during_the_senders_first_request_leaves_a_working_child(server):
    """Regression: a fork while the sender thread was importing encodings.idna for its first request gave the
    child a half-imported module. Every send from the child failed ("LookupError: unknown encoding: idna")
    and the child's own hostname lookups blocked forever. multiprocessing.Pool, gunicorn and celery fork
    right after a parent's first event in exactly this way. The SDK now imports the codec with itself, on
    the importing thread, so there is no import left to interrupt: the parent's first request goes ahead
    and the child works. Without that import, this test fails every time."""
    out = run_script(server, """
        if not STAGEABLE:
            print("UNSTAGEABLE", flush=True)
            sys.exit(0)
        imported_with_sdk = "encodings.idna" in sys.modules
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass  # run.end wakes the sender: its first request, and the process's first hostname lookup
        deadline = time.monotonic() + 10
        while not started.is_set() and c.stats()["sent"] == 0 and time.monotonic() < deadline:
            time.sleep(0.001)
        staged = started.is_set()  # True only if the sender is inside the import right now
        r, w = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(r)
            def blocked(*_):
                raise TimeoutError
            signal.signal(signal.SIGALRM, blocked)
            signal.alarm(3)
            try:
                "solace.example".encode("idna")  # the application's own hostname encoding
                app = "ok"
            except BaseException as e:
                app = type(e).__name__
            child_guard()
            with solace.run("child"):
                pass
            res = solace.flush(3)
            os.write(w, json.dumps(dict(app=app, delivered=res["delivered"], last_error=solace.stats()["last_error"])).encode())
            os._exit(0)
        os.close(w)
        gate.set()
        chunks = []
        while True:
            b = os.read(r, 65536)
            if not b:
                break
            chunks.append(b)
        wait_child(pid)
        print(json.dumps(dict(imported_with_sdk=imported_with_sdk, staged=staged)), flush=True)
        print(b"".join(chunks).decode(), flush=True)
        print(json.dumps(c.flush(5)), flush=True)
    """, prefix=GATED_IDNA_IMPORT)
    if out[0] == "UNSTAGEABLE":
        pytest.skip("this interpreter imports encodings.idna at startup, so there is no race to stage")
    parent, child, parent_flush = (json.loads(l) for l in out)
    assert child == {"app": "ok", "delivered": 2, "last_error": None}, (parent, child)
    assert parent == {"imported_with_sdk": True, "staged": False}
    assert parent_flush["dropped"] == 0
    assert_no_duplicates(server)
    runs = runs_by_name(server)
    assert len(runs["parent"]) == 2 and len(runs["child"]) == 2
    assert process_of(server, "child") != process_of(server, "parent")


# ---------------------------------------------------------------- the fork guard: a fork never splits a request
# A request runs inside the standard library, OpenSSL and the resolver, which take locks of their own. A child
# forked while the parent's sender held one inherits it held by a thread it does not have: with gunicorn
# --preload, the worker's own first ssl.create_default_context() then blocked forever. These tests stand a
# Python lock in for the library's (held for the length of the sender's hostname lookup) so the race is
# certain rather than a matter of timing.

LIBRARY_LOCK = """
import socket
LIB = threading.Lock()  # stands in for a lock a C library holds during the request (OpenSSL's, in the real deadlock)
inside = threading.Event()
_real_getaddrinfo = socket.getaddrinfo
def _held_lookup(*a, **k):
    if threading.current_thread() is threading.main_thread():
        return _real_getaddrinfo(*a, **k)
    with LIB:
        inside.set()
        time.sleep(LOOKUP_SECONDS)
        return _real_getaddrinfo(*a, **k)
socket.getaddrinfo = _held_lookup
"""


def stall(seconds):
    def r(body):
        time.sleep(seconds)
        return accept_all(body)
    return r


def test_a_fork_waits_for_the_request_in_progress_instead_of_splitting_it(server):
    out = run_script(server, "LOOKUP_SECONDS = 0.3\n" + LIBRARY_LOCK + textwrap.dedent("""
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        assert inside.wait(5)  # the sender is inside its request, holding the library's lock
        t0 = time.monotonic()
        pid = os.fork()
        if pid == 0:
            child_guard()
            free = LIB.acquire(timeout=2)  # the child's own use of the library
            if free:
                LIB.release()
            with solace.run("child"):
                pass
            r = solace.flush(3)
            print(json.dumps(dict(lib_free=free, delivered=r["delivered"])), flush=True)
            os._exit(0)
        waited = time.monotonic() - t0
        wait_child(pid)
        s = c.stats()
        print(json.dumps(dict(waited=waited, aborted=s["fork_aborted_requests"], unsafe=s["unsafe_forks"], flush=c.flush(5))), flush=True)
    """))
    child, parent = (json.loads(l) for l in out)
    assert child == {"lib_free": True, "delivered": 2}, child  # without the guard: lib_free False, delivered 0
    assert 0.1 < parent["waited"] < 1.5, parent  # waited for the request, not for FORK_WAIT
    assert parent["aborted"] == 0 and parent["unsafe"] == 0
    assert parent["flush"]["dropped"] == 0
    assert_no_duplicates(server)
    runs = runs_by_name(server)
    assert len(runs["parent"]) == 2 and len(runs["child"]) == 2


def test_a_request_that_outlasts_the_fork_wait_is_aborted_then_retried(server):
    server.responders.append(stall(4.0))  # the first request gets no answer for 4 s
    out = run_script(server, """
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        time.sleep(0.5)  # the request is now waiting for the answer
        t0 = time.monotonic()
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("child"):
                pass
            r = solace.flush(3)
            s = solace.stats()
            print(json.dumps(dict(delivered=r["delivered"], disabled=s["disabled"])), flush=True)
            os._exit(0)
        waited = time.monotonic() - t0
        wait_child(pid)
        r = c.flush(8)
        s = c.stats()
        print(json.dumps(dict(waited=waited, aborted=s["fork_aborted_requests"], unsafe=s["unsafe_forks"], flush=r, last_error=s["last_error"])), flush=True)
    """)
    child, parent = (json.loads(l) for l in out)
    from solace_sdk._transport import FORK_WAIT
    assert FORK_WAIT - 0.1 < parent["waited"] < FORK_WAIT + 0.9, parent  # waited FORK_WAIT, then aborted at once
    assert parent["aborted"] == 1 and parent["unsafe"] == 0, parent
    assert parent["flush"] == {"delivered": 2, "pending": 0, "dropped": 0}, parent  # retried, not lost
    assert "FORK_ABORTED" in parent["last_error"]
    assert child == {"delivered": 2, "disabled": None}, child  # the aborted request left the child safe
    runs = runs_by_name(server)
    assert len({e["event_id"] for e in runs["parent"]}) == 2  # the stalled request and its retry carry the same events
    assert len(runs["child"]) == 2


def test_a_request_that_cannot_be_stopped_quarantines_the_child_and_says_so(server):
    out = run_script(server, "LOOKUP_SECONDS = 4.0  # a hostname lookup that hangs: the one phase a fork cannot abort\n" + LIBRARY_LOCK + textwrap.dedent("""
        warnings = []
        class Capture(logging.Handler):
            def emit(self, record):
                warnings.append(record.getMessage())
        logging.getLogger("solace").addHandler(Capture())
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        assert inside.wait(5)
        t0 = time.monotonic()
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("child"):
                pass
            s = solace.stats()
            print(json.dumps(dict(disabled=s["disabled"], dropped=s["dropped"]["disabled"], threads=threading.active_count(),
                                  warned=any("forked while an SDK request" in w for w in warnings))), flush=True)
            os._exit(0)
        waited = time.monotonic() - t0
        wait_child(pid)
        r = c.flush(8)
        s = c.stats()
        print(json.dumps(dict(waited=waited, unsafe=s["unsafe_forks"], aborted=s["fork_aborted_requests"], flush=r,
                              warned=any("could not be stopped" in w for w in warnings))), flush=True)
    """))
    child, parent = (json.loads(l) for l in out)
    from solace_sdk._transport import FORK_ABORT_WAIT, FORK_WAIT
    assert FORK_WAIT + FORK_ABORT_WAIT - 0.1 < parent["waited"] < FORK_WAIT + FORK_ABORT_WAIT + 0.9, parent
    assert parent["unsafe"] == 1 and parent["warned"], parent
    assert parent["flush"] == {"delivered": 2, "pending": 0, "dropped": 0}, parent  # the parent itself is unaffected
    # The child never touches the network: no sender thread, its events counted as dropped, and it says why.
    assert child == {"disabled": "FORK_DURING_REQUEST", "dropped": 2, "threads": 1, "warned": True}, child
    assert "child" not in runs_by_name(server)


def test_ordinary_forks_and_subprocesses_are_not_delayed(server):
    server.responders.append(accept_all)
    server.responders.append(stall(3.0))  # the second request hangs while subprocess runs
    out = run_script(server, """
        import shutil, subprocess
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("warm"):
            pass
        c.flush(5)
        times = []
        for i in range(20):  # no request in progress: forks go straight through
            t0 = time.monotonic()
            pid = os.fork()
            if pid == 0:
                os._exit(0)
            times.append(time.monotonic() - t0)
            wait_child(pid)
        with solace.run("during"):
            pass
        time.sleep(0.5)  # a request is in progress now
        t0 = time.monotonic()
        subprocess.run([shutil.which("true") or "/bin/true"], check=True)  # fork + exec runs no Python fork hooks
        sub = time.monotonic() - t0
        print(json.dumps(dict(max_fork=max(times), subprocess=sub, flush=c.flush(8))), flush=True)
    """)
    r = json.loads(out[0])
    assert r["max_fork"] < 0.05, r
    assert r["subprocess"] < 1.0, r  # not held back by the stalled request
    assert r["flush"]["dropped"] == 0 and r["flush"]["pending"] == 0, r  # the parent's lock was released every time


def test_a_fork_from_an_sdk_callback_does_not_wait_for_itself(server):
    from conftest import error
    server.responders.append(error("UNAVAILABLE", 503))
    out = run_script(server, """
        durations = []
        def on_error(err):  # runs on the sender thread, between two attempts
            t0 = time.monotonic()
            pid = os.fork()
            if pid == 0:
                os._exit(0)
            durations.append(time.monotonic() - t0)
            wait_child(pid)
        c = solace.init(KEY, URL, flush_interval=0.05, on_error=on_error)
        with solace.run("parent"):
            pass
        print(json.dumps(dict(flush=c.flush(8), durations=durations)), flush=True)
    """)
    r = json.loads(out[0])
    assert r["durations"] and max(r["durations"]) < 0.5, r
    assert r["flush"]["delivered"] == 2, r


def test_threads_forking_at_once_each_wait_for_the_request(server):
    out = run_script(server, "LOOKUP_SECONDS = 0.3\n" + LIBRARY_LOCK + textwrap.dedent("""
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        assert inside.wait(5)
        go = threading.Barrier(4)
        pids = []
        def fork_one(i):
            go.wait()
            pid = os.fork()
            if pid == 0:
                free = LIB.acquire(timeout=2)
                os.write(1, (json.dumps(dict(child=i, lib_free=free)) + "\\n").encode())  # one atomic write
                os._exit(0)
            pids.append(pid)
        threads = [threading.Thread(target=fork_one, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        statuses = [os.waitpid(pid, 0)[1] for pid in pids]  # all children done before the parent prints
        for st in statuses:
            print("CHILD_STATUS", st, flush=True)
        r = c.flush(5)
        with solace.run("after"):
            pass
        print(json.dumps(dict(flush=r, after=c.flush(5))), flush=True)
    """))
    children = [json.loads(l) for l in out if '"child"' in l]
    parent = json.loads(out[-1])
    assert sorted(ch["child"] for ch in children) == [0, 1, 2, 3]
    assert all(ch["lib_free"] for ch in children), children
    assert parent["flush"]["dropped"] == 0 and parent["after"]["delivered"] == 2, parent  # every lock released
