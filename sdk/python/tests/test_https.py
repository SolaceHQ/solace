"""HTTPS: the transport's own connection handling over real TLS (certificate verification on), with forks.

The SDK opens its connections itself so a fork can abort a request in progress: its sockets are known from
before connect, and the TLS socket from before the handshake. These tests check that delivery, the fork
guard and the clean-up of connections and locks work over TLS, in the parent and in the child.
"""
from __future__ import annotations

import json
import os

import pytest

import solace_sdk

from conftest import KEY, accept_all, stall
from test_fork import assert_no_duplicates, run_script, runs_by_name

pytestmark = pytest.mark.skipif(not hasattr(os, "fork"), reason="no os.fork on this platform")


def test_https_delivers_events_with_certificate_verification(tls_server, monkeypatch):
    c = solace_sdk.Client(KEY, tls_server.url, flush_interval=0.05)
    try:
        with c.run("over-tls") as r:
            with r.tool("search"):
                pass
        res = c.flush(5)
        assert res == {"delivered": 4, "pending": 0, "dropped": 0}
        assert tls_server.handshakes >= 1 and len(tls_server.events) == 4
        t = c.transport
        assert t._socks == [] and not t._io.locked()  # nothing left over from the request
    finally:
        c.transport.close(1)

    # Verification is real: without the test certificate in the trust store, nothing is delivered.
    monkeypatch.delenv("SSL_CERT_FILE")
    untrusting = solace_sdk.Client(KEY, tls_server.url, flush_interval=0.05, max_retries=0)
    try:
        with untrusting.run("untrusted"):
            pass
        res = untrusting.flush(5)
        assert res["delivered"] == 0
        assert "CERTIFICATE_VERIFY_FAILED" in (untrusting.stats()["last_error"] or "")
    finally:
        untrusting.transport.close(1)
    assert "untrusted" not in runs_by_name(tls_server)


def test_https_fork_during_a_request_waits_for_it_and_both_processes_deliver(tls_server):
    tls_server.responders.append(stall(0.4))  # the parent's request is in progress for 0.4 s
    out = run_script(tls_server, """
        import ssl
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        time.sleep(0.15)  # the request is in progress: handshake done, waiting for the answer
        t0 = time.monotonic()
        pid = os.fork()
        if pid == 0:
            child_guard()
            ssl.create_default_context()  # the child's own TLS works (it would block if the fork split the request)
            with solace.run("child"):
                pass
            r = solace.flush(5)
            print(json.dumps(dict(delivered=r["delivered"], last_error=solace.stats()["last_error"])), flush=True)
            os._exit(0)
        waited = time.monotonic() - t0
        wait_child(pid)
        r = c.flush(5)
        s = c.stats()
        print(json.dumps(dict(waited=waited, flush=r, aborted=s["fork_aborted_requests"], unsafe=s["unsafe_forks"])), flush=True)
    """)
    child, parent = (json.loads(l) for l in out)
    assert child == {"delivered": 2, "last_error": None}, child
    assert 0.1 < parent["waited"] < 1.5, parent  # waited for the request to finish, not FORK_WAIT
    assert parent["flush"] == {"delivered": 2, "pending": 0, "dropped": 0}, parent
    assert parent["aborted"] == 0 and parent["unsafe"] == 0, parent
    assert_no_duplicates(tls_server)
    runs = runs_by_name(tls_server)
    assert len(runs["parent"]) == 2 and len(runs["child"]) == 2


def test_https_stalled_tls_handshake_is_aborted_by_a_fork_and_retried(tls_server):
    tls_server.stall_handshakes.append(4.0)  # the first connection's handshake gets no answer for 4 s
    out = run_script(tls_server, """
        c = solace.init(KEY, URL, flush_interval=0.05)
        with solace.run("parent"):
            pass
        time.sleep(0.5)  # the sender is stuck in the TLS handshake
        t0 = time.monotonic()
        pid = os.fork()
        if pid == 0:
            child_guard()
            with solace.run("child"):
                pass
            r = solace.flush(5)
            s = solace.stats()
            print(json.dumps(dict(delivered=r["delivered"], disabled=s["disabled"])), flush=True)
            os._exit(0)
        waited = time.monotonic() - t0
        wait_child(pid)
        r = c.flush(8)
        s = c.stats()
        print(json.dumps(dict(waited=waited, flush=r, aborted=s["fork_aborted_requests"], unsafe=s["unsafe_forks"],
                              retries=s["retries"], last_error=s["last_error"])), flush=True)
    """)
    child, parent = (json.loads(l) for l in out)
    from solace_sdk._transport import FORK_WAIT
    assert FORK_WAIT - 0.1 < parent["waited"] < FORK_WAIT + 0.9, parent  # waited FORK_WAIT, then aborted at once
    assert parent["aborted"] == 1 and parent["unsafe"] == 0, parent
    assert parent["retries"] == 0, parent  # the retry after an abort does not use up the retry budget
    assert parent["flush"] == {"delivered": 2, "pending": 0, "dropped": 0}, parent
    assert "FORK_ABORTED" in parent["last_error"]
    assert child == {"delivered": 2, "disabled": None}, child
    assert_no_duplicates(tls_server)  # the stalled connection never carried the request
    runs = runs_by_name(tls_server)
    assert len(runs["parent"]) == 2 and len(runs["child"]) == 2


def test_https_connections_and_locks_are_cleaned_up_in_parent_and_child(tls_server):
    tls_server.responders.extend([accept_all] * 11 + [stall(0.4)])  # the 12th request is in progress at the fork
    out = run_script(tls_server, """
        from solace_sdk import _transport
        def sockets():
            d = "/proc/self/fd"
            if not os.path.isdir(d):
                return None
            n = 0
            for f in os.listdir(d):
                try:
                    n += os.readlink(os.path.join(d, f)).startswith("socket:")
                except OSError:
                    pass
            return n
        def state(t):
            return dict(io_locked=t._io.locked(), socks=len(t._socks), waiting=t._fork_waiting, aborting=t._aborting,
                        unsafe=t._fork_unsafe, forks=len(_transport._forks), fork_lock=_transport._fork_lock.locked())
        clean = dict(io_locked=False, socks=0, waiting=0, aborting=0, unsafe=0, forks=0, fork_lock=False)
        c = solace.init(KEY, URL, flush_interval=0.05)
        t = c.transport
        with solace.run("warm"):
            pass
        c.flush(5)
        base = sockets()
        for i in range(10):
            with solace.run(f"r{i}"):
                pass
            c.flush(5)
        after_requests = sockets()
        with solace.run("during"):
            pass
        time.sleep(0.15)  # the 12th request is in progress
        pid = os.fork()
        if pid == 0:
            child_guard()
            fresh = dict(state(t), opener=t._opener is None, sender=t._thread is None, sockets=sockets())
            with solace.run("child"):
                pass
            r = solace.flush(5)
            done = dict(state(t), delivered=r["delivered"], sockets=sockets())
            print(json.dumps(dict(fresh=fresh, done=done)), flush=True)
            os._exit(0)
        right_after = state(t)
        wait_child(pid)
        r = c.flush(5)
        print(json.dumps(dict(base=base, after_requests=after_requests, right_after=right_after, flush=r,
                              final=dict(state(t), sockets=sockets()), clean=clean)), flush=True)
    """)
    child, parent = (json.loads(l) for l in out)
    clean = parent["clean"]
    # Parent: the lock and the fork bookkeeping are released as soon as the fork returns, and no connection
    # is left open, after ten requests or after the fork.
    assert parent["right_after"] == clean, parent
    assert {k: parent["final"][k] for k in clean} == clean, parent
    assert parent["flush"]["dropped"] == 0 and parent["flush"]["pending"] == 0, parent
    if parent["base"] is not None:
        assert parent["after_requests"] == parent["base"] == parent["final"]["sockets"], parent
    # Child: fresh, unlocked state; no sender thread and no connection handler until it first sends; the
    # parent's connections are not inherited (the fork waited for the request to finish); none left after.
    assert {k: child["fresh"][k] for k in clean} == clean, child
    assert child["fresh"]["opener"] and child["fresh"]["sender"], child
    assert {k: child["done"][k] for k in clean} == clean, child
    assert child["done"]["delivered"] == 2, child
    if parent["base"] is not None:
        assert child["fresh"]["sockets"] == parent["base"] == child["done"]["sockets"], (parent, child)
    assert_no_duplicates(tls_server)
