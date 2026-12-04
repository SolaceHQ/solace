"""Delivery is bounded and every loss is visible: counted, logged, called back, returned by flush()."""
from __future__ import annotations

import logging
import socket
import time

import pytest

import solace_sdk as solace

from conftest import KEY, accept_all, error


def one_run(c, n_tools=1, name="r"):
    with c.run(name) as run:
        for _ in range(n_tools):
            with run.tool("t"):
                pass
    return run


def test_retries_server_errors_then_delivers(server, make_client):
    server.responders = [error("INTERNAL", 500, "0.01"), error("INTERNAL", 502, "0.01")]
    c = make_client()
    one_run(c)
    assert c.flush(10) == {"delivered": 4, "pending": 0, "dropped": 0}
    s = c.stats()
    assert s["retries"] == 2 and s["failed_requests"] == 2 and s["dropped_total"] == 0
    assert len(server.requests) == 3
    assert [e["event_id"] for e in server.requests[0]["events"]] == [e["event_id"] for e in server.requests[2]["events"]]  # same ids: idempotent


def test_rate_limited_is_retried_after_retry_after(server, make_client):
    server.responders = [error("RATE_LIMITED", 429, "0.01")]
    c = make_client()
    one_run(c)
    assert c.flush(10)["delivered"] == 4


def test_gives_up_after_max_retries_and_counts_the_loss(server, make_client, caplog):
    server.responders = [error("INTERNAL", 500, "0.01")] * 3
    drops = []
    c = make_client(max_retries=2, on_drop=lambda reason, events: drops.append((reason, len(events))))
    with caplog.at_level(logging.WARNING, logger="solace"):
        one_run(c)
        r = c.flush(10)
    assert r == {"delivered": 0, "pending": 0, "dropped": 4}
    assert c.stats()["dropped"]["retries_exhausted"] == 4
    assert drops == [("retries_exhausted", 4)]
    assert "4 event(s) not delivered (retries_exhausted)" in caplog.text


def test_network_down_is_retried_then_dropped(make_client):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    c = solace.Client(KEY, f"http://127.0.0.1:{port}", flush_interval=0.05, max_retries=1, timeout=1)
    try:
        one_run(c)
        r = c.flush(10)
        assert r["dropped"] == 4 and c.stats()["last_error"].startswith("network")
    finally:
        c.transport.close(0)


def test_auth_refusal_disables_sending_and_logs_an_error(server, make_client, caplog):
    server.responders = [error("UNAUTHENTICATED", 401)]
    errors = []
    c = make_client(on_error=errors.append)
    with caplog.at_level(logging.WARNING, logger="solace"):
        one_run(c)
        c.flush(5)
        one_run(c)  # after the refusal: dropped immediately, not sent
        c.flush(5)
    s = c.stats()
    assert s["disabled"] == "UNAUTHENTICATED" and s["disabled_reason"] == "auth" and s["dropped"]["auth"] == 8
    assert s["dropped"]["disabled"] == 0
    assert "SOLACE_INGEST_KEY" in s["disabled_message"]
    assert len(server.requests) == 1
    assert errors[0].kind == "auth" and errors[0].status == 401
    assert any(r.levelno == logging.ERROR and "key was refused" in r.getMessage() and "Sending is stopped" in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize(
    "code,status,says,not_says",
    [
        ("INGEST_DISABLED", 404, "not enabled on the Solace deployment", "SOLACE_INGEST_KEY"),
        ("INGEST_NOT_ENABLED", 403, "not in the invite-only SDK beta", "SOLACE_INGEST_KEY"),
    ],
)
def test_ingestion_not_enabled_is_not_an_auth_failure(server, make_client, caplog, code, status, says, not_says):
    """Disabled ingestion is reported as 'disabled', with advice that does not blame the key."""
    server.responders = [error(code, status)]
    errors, drops = [], []
    c = make_client(on_error=errors.append, on_drop=lambda reason, events: drops.append((reason, len(events))))
    with caplog.at_level(logging.WARNING, logger="solace"):
        one_run(c)
        r1 = c.flush(5)
        one_run(c)  # dropped locally, never sent
        r2 = c.flush(5)
    s = c.stats()
    assert s["disabled"] == code and s["disabled_reason"] == "disabled"
    assert s["dropped"]["disabled"] == 8 and s["dropped"]["auth"] == 0 and s["dropped_total"] == 8
    assert r1 == {"delivered": 0, "pending": 0, "dropped": 4} and r2 == {"delivered": 0, "pending": 0, "dropped": 4}
    assert len(server.requests) == 1
    assert errors[0].kind == "disabled" and errors[0].status == status and errors[0].code == code
    assert says in s["disabled_message"] and not_says not in s["disabled_message"]
    assert s["last_error"].startswith("disabled:")
    assert {reason for reason, _ in drops} == {"disabled"}
    err = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert len(err) == 1 and says in err[0] and not_says not in err[0]
    assert "(disabled)" in caplog.text and "(auth)" not in caplog.text


def test_disabled_drops_are_reported_per_run(server, make_client):
    server.responders = [error("INGEST_DISABLED", 404)]
    c = make_client()
    with c.run("r") as run:
        with run.tool("t"):
            pass
        c.flush(5)
        assert run._dropped == 3  # run.start, tool.start, tool.end
    assert c.stats()["dropped"]["disabled"] == 4  # and the run.end, dropped locally


def test_per_event_rejections_are_counted_and_attributed_to_their_run(server, make_client):
    def reject_second(body):
        ev = body["events"]
        return 200, {"schema": "solace.ingest.v1", "accepted": len(ev) - 1, "duplicates": 0, "rejected": [{"index": 1, "event_id": ev[1]["event_id"], "code": "INVALID_EVENT", "message": "x"}], "min_flush_interval_ms": 10}, {}

    server.responders = [reject_second]
    errors = []
    c = make_client(on_error=errors.append)
    with c.run("r") as run:
        with run.tool("t"):
            pass
        c.flush(5)  # the tool.start is rejected
    r = c.flush(5)
    assert c.stats()["dropped"]["rejected"] == 1
    assert errors[0].code == "INVALID_EVENT"
    end = [e for e in server.events if e["type"] == "run.end"][0]
    assert end["dropped"] == 1  # the run knows it lost one event
    assert r["dropped"] == 0  # already reported by the earlier flush


def test_quota_pauses_sending_and_drops_with_a_reason(server, make_client):
    server.responders = [error("QUOTA_EXCEEDED", 429, "3600")]
    c = make_client()
    one_run(c)
    c.flush(5)
    one_run(c)  # paused: dropped immediately as quota
    s = c.stats()
    assert s["dropped"]["quota"] == 8 and len(server.requests) == 1


def test_bounded_queue_drops_new_events_but_keeps_run_ends(server, make_client):
    c = solace.Client(KEY, server.url, flush_interval=60, max_queue=3, _start_thread=False)
    with c.run("r") as run:  # run.start
        for _ in range(3):  # 6 more events into a queue of 3
            with run.tool("t"):
                pass
    t = c.transport
    queued = [e["type"] for e in t._q]
    assert queued[-1] == "run.end" and len(queued) == 3
    assert c.stats()["dropped"]["queue_full"] == 5


def test_batches_respect_the_batch_size_and_flush_interval(server, make_client):
    c = make_client(max_batch=5, flush_interval=0.05)
    one_run(c, n_tools=6)  # 14 events
    c.flush(5)
    assert [len(r["events"]) for r in server.requests] == [5, 5, 4]


def test_server_minimum_interval_is_honoured(server, make_client):
    def slow(body):
        code, payload, h = accept_all(body)
        payload["min_flush_interval_ms"] = 30_000
        return code, payload, h

    server.responders = [slow]
    c = make_client(flush_interval=0.05)
    one_run(c)
    c.flush(5)
    assert c.transport._min_interval == 30.0
    one_run(c)
    time.sleep(0.3)
    assert len(server.requests) == 1  # waits for the interval (flush() would send now)


def test_strict_flush_raises_on_loss(server, make_client):
    server.responders = [error("INVALID_ENVELOPE", 400)]
    c = make_client(strict=True)
    one_run(c)
    with pytest.raises(solace.SolaceDeliveryError) as e:
        c.flush(5)
    assert e.value.result["dropped"] == 4


def test_delivery_health_is_reported_to_the_server(server, make_client):
    server.responders = [error("INVALID_ENVELOPE", 400)]
    c = make_client()
    one_run(c)
    c.flush(5)
    one_run(c)
    c.flush(5)
    d = server.requests[-1]["delivery"]
    assert d["dropped"] == {"rejected": 4} and d["process_id"] == c.process_id


def test_shutdown_logs_a_summary_of_losses(server, make_client, caplog):
    server.responders = [error("INVALID_ENVELOPE", 400)]
    c = make_client()
    one_run(c)
    with caplog.at_level(logging.WARNING, logger="solace"):
        c.shutdown(5)
    assert "were not delivered in this process" in caplog.text
    one_run(c)  # after shutdown: counted, not sent
    assert c.stats()["dropped"]["shutdown"] == 4


def test_agent_code_never_sees_delivery_exceptions(server, make_client):
    server.responders = [error("INTERNAL", 500, "0.01")] * 10
    c = make_client(max_retries=0, on_error=lambda e: 1 / 0, on_drop=lambda r, e: 1 / 0)
    one_run(c)  # callbacks raise inside the SDK; nothing reaches here
    c.flush(5)
    assert c.stats()["dropped"]["retries_exhausted"] == 4


# ---------------------------------------------------------------- retries, shutdown and run-end delivery


@pytest.mark.parametrize("status", [408, 425])
def test_request_timeout_and_too_early_are_retried(server, make_client, status):
    server.responders = [error("TRY_AGAIN", status, "0.01")]
    c = make_client()
    one_run(c)
    assert c.flush(10) == {"delivered": 4, "pending": 0, "dropped": 0}
    assert c.stats()["retries"] == 1


def test_backoff_is_capped_full_jitter_and_honours_retry_after():
    from solace_sdk import _transport as t

    c = solace.Client(KEY, "http://127.0.0.1:9", _start_thread=False)
    tr = c.transport
    for attempt in range(1, 12):
        cap = min(t.BACKOFF_CAP, t.BACKOFF_BASE * 2 ** (attempt - 1))
        delays = [tr._retry_delay(attempt, None) for _ in range(200)]
        assert all(0 <= d <= cap for d in delays)
        assert min(delays) < cap / 4  # full jitter: spread over the whole range, not clustered near the cap
    assert tr._retry_delay(3, 7.0) == 7.0
    assert tr._retry_delay(3, 600.0) == t.RETRY_AFTER_CAP
    assert solace.Client(KEY, "http://127.0.0.1:9", _start_thread=False).transport.max_retries == 5  # default


def test_close_cuts_a_retry_wait_short_and_counts_the_batch(server, make_client):
    server.responders = [error("INTERNAL", 503, "30")]  # a long Retry-After
    c = make_client()
    one_run(c)
    deadline = time.monotonic() + 5
    while c.stats()["retries"] == 0 and time.monotonic() < deadline:
        time.sleep(0.01)
    t0 = time.monotonic()
    c.transport.close(0.1)
    assert time.monotonic() - t0 < 2
    s = c.stats()
    assert s["dropped"]["shutdown"] == 4 and s["dropped"]["retries_exhausted"] == 0 and s["pending"] == 0
    time.sleep(0.2)
    assert len(server.requests) == 1  # the retry was abandoned, not sent after close


def test_close_counts_a_batch_still_on_the_wire_once(server, make_client):
    import threading

    gate = threading.Event()

    def stuck(body):
        gate.wait(5)
        return accept_all(body)

    server.responders = [stuck]
    c = make_client()
    one_run(c)
    deadline = time.monotonic() + 5
    while c.transport._inflight == 0 and time.monotonic() < deadline:
        time.sleep(0.01)
    t0 = time.monotonic()
    c.transport.close(0.1, grace=0.2)
    assert time.monotonic() - t0 < 2
    assert c.stats()["dropped"]["shutdown"] == 4
    gate.set()  # the request now completes; the batch must not be counted a second time
    deadline = time.monotonic() + 5
    while c.transport._inflight and time.monotonic() < deadline:
        time.sleep(0.01)
    s = c.stats()
    assert s["dropped_total"] == 4 and s["sent"] == 0


def test_a_run_end_is_sent_promptly_without_waiting_for_the_flush_interval(server, make_client):
    c = make_client(flush_interval=30)
    with c.run("quick"):
        pass
    deadline = time.monotonic() + 3
    while len(server.events) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert [e["type"] for e in server.events] == ["run.start", "run.end"]


def test_ending_a_run_can_wait_for_delivery(server, make_client):
    c = make_client(flush_interval=30)
    run = c.run("explicit").start()
    with run.tool("t"):
        pass
    assert run.end(flush_timeout=5) == {"delivered": 4, "pending": 0, "dropped": 0}
    assert run.end(flush_timeout=5) is None  # already ended
    with c.run("ctx", flush_timeout=5):
        pass
    assert [e["type"] for e in server.events][-2:] == ["run.start", "run.end"]  # delivered before the block returned
    assert c.run("plain").start().end() is None  # by default ending a run never blocks
