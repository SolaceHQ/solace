"""Bounded, observable delivery of events to POST /api/v1/ingest (solace.ingest.v1).

- Events go into a bounded in-memory queue; the agent's code never blocks on the network and never
  sees an exception from delivery.
- A daemon thread sends batches every `flush_interval` seconds (and never more often than the server's
  advertised minimum), or sooner when a full batch is waiting or `flush()` is called.
- Network errors, 5xx, 408, 425 and 429 RATE_LIMITED are retried with capped exponential backoff and
  full jitter, honouring Retry-After, at most `max_retries` times. Then the batch is dropped as
  `retries_exhausted`. A retry wait is cut short by close(): the batch is then counted as `shutdown`.
- A run.end wakes the sender, so a finished run is sent as soon as the server's minimum interval allows.
- Fork-safe: in a child created with os.fork(), each transport starts over with new locks, an empty queue
  (the parent still delivers what it had queued), fresh statistics and a new process id, and starts its
  own sender thread when the child first queues an event. Nothing is sent twice and no lock held by a
  parent thread at the time of the fork is ever waited on. The one module the send path would import
  lazily (encodings.idna) is imported with the SDK, so a fork cannot catch it half-imported.
- A fork never splits an SDK request. A request holds locks inside the standard library, OpenSSL and the
  resolver; a child forked mid-request would inherit them held by a thread it does not have, and its own
  first TLS or hostname lookup could block forever. So a fork first waits for the request in progress
  (normally a few milliseconds, at most FORK_WAIT seconds). A request still running then is aborted (its
  socket is shut down; the batch is retried at once, without using up a retry, and the server de-duplicates
  events) and the fork waits up to FORK_ABORT_WAIT seconds more. A fork cannot be refused from Python, so if
  the request still holds on (only DNS resolution cannot be interrupted), the fork goes ahead, but not
  silently: the child never sends (its events are counted as dropped, reason "disabled", with stats()
  saying why), and both processes log a warning. Forks while no request is in progress are not delayed,
  and subprocess (fork + exec) never waits.
- Every event that is not delivered is counted by reason (see DROP_REASONS), attributed to its run, logged
  (first occurrence of each reason, then at most one summary a minute) and passed to `on_drop`.
"""
from __future__ import annotations

import json
import logging
import random
import socket
import threading
import time
import urllib.error
import urllib.request
import weakref
import os
import secrets
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable, Deque, Dict, List, Optional

from ._version import SDK_NAME, __version__

# Load the IDNA codec now, on the thread importing the SDK (normally the main thread, before any fork).
# socket.getaddrinfo imports encodings.idna lazily on a process's first hostname lookup, which would be the
# sender thread's first request. A fork() while that import is in progress (multiprocessing.Pool, gunicorn
# or celery forking workers just after the first event) leaves the child a half-initialised module and an
# import lock owned by a thread that does not exist there: every send from the child then fails with
# "LookupError: unknown encoding: idna", and the child's own hostname lookups block forever. This is the
# only module the send path imports lazily (urllib.request, http.client and ssl are loaded above).
try:
    import encodings.idna  # noqa: F401
except ImportError:  # a stripped-down Python without it: there is nothing to load early
    pass

log = logging.getLogger("solace")

SCHEMA = "solace.ingest.v1"
DROP_REASONS = ("queue_full", "retries_exhausted", "rejected", "oversize", "auth", "disabled", "quota", "shutdown")
# Why sending stopped for good in this process. "auth": the key was refused. "disabled": ingestion is not
# enabled (on the deployment, or for the key's workspace); the key itself was not the problem.
_REFUSALS = {
    "INGEST_DISABLED": ("disabled", "SDK ingestion is not enabled on the Solace deployment at {url}. Check SOLACE_ENDPOINT; if it is right, the deployment does not accept SDK events."),
    "INGEST_NOT_ENABLED": ("disabled", "The key is valid, but its workspace is not in the invite-only SDK beta yet. Ask the Solace team to enable the workspace."),
    "UNAUTHENTICATED": ("auth", "The ingestion key was refused: it is missing, mistyped or revoked, or its workspace no longer exists. Check SOLACE_INGEST_KEY, or create a new key in Solace (SDK page)."),
}
MAX_BODY_BYTES = 450_000  # below the server's 512,000-byte limit, leaving room for the envelope
RETRYABLE_STATUS = (408, 425, 429)  # plus every 5xx and network errors
BACKOFF_BASE = 0.5  # seconds; the n-th retry waits a random time in [0, min(BACKOFF_CAP, BACKOFF_BASE * 2**(n-1))]
BACKOFF_CAP = 30.0
RETRY_AFTER_CAP = 60.0

_live: "weakref.WeakSet[Transport]" = weakref.WeakSet()


FORK_WAIT = 2.0  # seconds a fork waits for an SDK request in progress to finish
FORK_ABORT_WAIT = 1.0  # then, after aborting that request, seconds it waits for the request to stop
# What each forking thread is doing, keyed by thread id: several threads may fork at the same time, and each
# must release only what it acquired. The counters on each transport (_fork_waiting, _aborting, _fork_unsafe)
# are changed under _fork_lock, which is never held while waiting or across a fork.
_fork_lock = threading.Lock()
_forks: Dict[int, Dict[str, List["Transport"]]] = {}


def _bump(ts: List["Transport"], attr: str, n: int) -> None:
    with _fork_lock:
        for t in ts:
            setattr(t, attr, getattr(t, attr) + n)


def _before_fork() -> None:
    """Runs in the forking thread, before the fork. Never raises: CPython ignores errors here and forks."""
    me = threading.get_ident()
    state: Dict[str, List["Transport"]] = {"waiting": [], "held": [], "aborting": [], "unsafe": []}
    _forks[me] = state
    try:
        ts = [t for t in list(_live) if not t._is_sender_thread(me)]  # the sender itself is never mid-request here
        state["waiting"] = ts
        _bump(ts, "_fork_waiting", 1)  # no new request starts until this fork is done
        deadline = time.monotonic() + FORK_WAIT
        late = []
        for t in ts:
            if t._io.acquire(timeout=max(0.0, deadline - time.monotonic())):
                state["held"].append(t)
            else:
                late.append(t)
        if not late:
            return
        state["aborting"] = late
        _bump(late, "_aborting", 1)
        for t in late:
            t._abort_request()
        deadline = time.monotonic() + FORK_ABORT_WAIT
        for t in late:
            if t._io.acquire(timeout=max(0.0, deadline - time.monotonic())):
                state["held"].append(t)
            else:
                state["unsafe"].append(t)
        _bump(state["unsafe"], "_fork_unsafe", 1)  # read by the child (quarantine)
    except Exception:
        pass


def _after_fork_in_parent() -> None:
    state = _forks.pop(threading.get_ident(), None)
    if not state:
        return
    for t in state["held"]:
        try:
            t._io.release()
        except Exception:
            pass
    try:
        _bump(state["unsafe"], "_fork_unsafe", -1)
        _bump(state["aborting"], "_aborting", -1)
        _bump(state["waiting"], "_fork_waiting", -1)
    except Exception:
        pass
    for t in state["unsafe"]:
        try:
            with t._lock:
                t.stats.unsafe_forks += 1
            log.warning("solace: a fork went ahead while an SDK request could not be stopped within %.0f s "
                        "(DNS resolution in progress?). The child process will not send SDK events.", FORK_WAIT + FORK_ABORT_WAIT)
        except Exception:
            pass


def _after_fork_in_child() -> None:
    global _fork_lock
    _fork_lock = threading.Lock()  # another parent thread may have held it at the time of the fork
    _forks.clear()
    for t in list(_live):
        try:
            t._reinit_after_fork()
        except Exception:  # never break the child process
            pass


if hasattr(os, "register_at_fork"):
    os.register_at_fork(before=_before_fork, after_in_parent=_after_fork_in_parent, after_in_child=_after_fork_in_child)


class _TrackingContext:
    """Wraps an SSLContext so the TLS socket is known to its transport before the handshake starts."""

    def __init__(self, ctx: Any, transport: "Transport") -> None:
        self._ctx = ctx
        self._transport = transport

    def wrap_socket(self, sock: socket.socket, server_hostname: Optional[str] = None, **kw: Any) -> Any:
        kw["do_handshake_on_connect"] = False
        tls = self._ctx.wrap_socket(sock, server_hostname=server_hostname, **kw)
        self._transport._track(tls)
        tls.do_handshake()
        return tls

    def __getattr__(self, name: str) -> Any:
        return getattr(self._ctx, name)


class _TrackingMixin:
    """urllib handler: the connection's sockets are known to the transport, so a fork can abort the request."""

    def __init__(self, transport: "Transport") -> None:
        super().__init__()  # type: ignore[call-arg]
        self._transport_ref = weakref.ref(transport)

    def do_open(self, http_class: Any, req: Any, **kw: Any) -> Any:
        transport = self._transport_ref()

        def connection(host: str, **ckw: Any) -> Any:
            conn = http_class(host, **ckw)
            if transport is not None:
                conn._create_connection = transport._open_socket
                if getattr(conn, "_context", None) is not None:
                    conn._context = _TrackingContext(conn._context, transport)
            return conn

        return super().do_open(connection, req, **kw)  # type: ignore[misc]


class _HTTPHandler(_TrackingMixin, urllib.request.HTTPHandler):
    pass


class _HTTPSHandler(_TrackingMixin, urllib.request.HTTPSHandler):
    pass


@dataclass
class DeliveryError:
    """What went wrong with a request (passed to on_error)."""

    kind: str  # "network", "http", "auth", "disabled", "quota", "rejected"
    status: Optional[int]
    code: Optional[str]
    message: str


@dataclass
class _Stats:
    queued: int = 0
    sent: int = 0  # accepted + duplicates, as acknowledged by the server
    duplicates: int = 0
    requests: int = 0
    failed_requests: int = 0
    retries: int = 0
    fork_aborted_requests: int = 0  # requests aborted so that a fork could go ahead safely (then retried)
    unsafe_forks: int = 0  # forks that went ahead during a request that could not be stopped
    dropped: Dict[str, int] = field(default_factory=lambda: {r: 0 for r in DROP_REASONS})
    last_error: Optional[str] = None
    last_error_at: Optional[float] = None
    last_success_at: Optional[float] = None


class Transport:
    def __init__(
        self,
        *,
        api_key: str,
        endpoint: str,
        capture: Dict[str, bool],
        process_id: str,
        flush_interval: float,
        max_batch: int,
        max_queue: int,
        timeout: float,
        max_retries: int,
        on_error: Optional[Callable[[DeliveryError], None]],
        on_drop: Optional[Callable[[str, List[dict]], None]],
        on_run_drop: Callable[[str, int], None],
        start_thread: bool = True,
    ) -> None:
        self.api_key = api_key
        self.url = endpoint.rstrip("/") + "/api/v1/ingest"
        self.capture = dict(capture)
        self.process_id = process_id
        self.flush_interval = flush_interval
        self.max_batch = max(1, min(max_batch, 200))
        self.max_queue = max_queue
        self.timeout = timeout
        self.max_retries = max_retries
        self.on_error = on_error
        self.on_drop = on_drop
        self.on_run_drop = on_run_drop
        self._auto_thread = start_thread
        self._pid = os.getpid()
        self._init_state()
        self._thread: Optional[threading.Thread] = None
        _live.add(self)
        if start_thread:
            self._start_thread()

    def _init_state(self) -> None:
        self._q: Deque[dict] = deque()
        self._lock = threading.RLock()  # reentrant: on_drop callbacks may call stats()
        self._io = threading.Lock()  # held by the sender for the whole of each HTTP request
        self._socks: List[socket.socket] = []  # sockets of the request in progress
        self._socks_lock = threading.Lock()
        self._opener: Optional[urllib.request.OpenerDirector] = None
        self._fork_waiting = 0  # forks waiting for (or holding) the request lock
        self._aborting = 0  # forks that aborted the request in progress
        self._fork_unsafe = 0  # forks going ahead during a request that could not be stopped
        self._wake = threading.Condition(self._lock)
        self._idle = threading.Condition(self._lock)
        self._inflight = 0
        self._flush_requested = False
        self._closed = False
        self._disabled: Optional[str] = None  # error code, once the server refused this process for good
        self._disabled_reason: Optional[str] = None  # "auth" or "disabled": the drop reason for later events
        self._disabled_message: Optional[str] = None
        self._paused_until = 0.0  # quota / capacity pause
        self._min_interval = self.flush_interval
        self._last_send = 0.0
        self._inflight_batch: List[dict] = []
        self._abandoned = False  # close() gave up on an in-flight batch and counted it as `shutdown`
        self.stats = _Stats()
        self._warned: Dict[str, float] = {}
        self._pending_summary: Dict[str, int] = {}

    def _start_thread(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="solace-sdk-sender", daemon=True)
        self._thread.start()

    def _ensure_thread_locked(self) -> None:
        # After a fork the child has no sender thread; it starts one when it first has work.
        if self._auto_thread and self._thread is None and not self._closed:
            self._start_thread()

    def _reinit_after_fork(self) -> None:
        """Runs in a forked child, while it is still single-threaded. Never touches the inherited locks:
        another parent thread may have held them at the time of the fork, and that thread does not exist
        here. The queue is the parent's to deliver; keeping it would send every event twice."""
        if os.getpid() == self._pid:
            return
        disabled = (self._disabled, self._disabled_reason, self._disabled_message)
        paused, min_interval, closed = self._paused_until, self._min_interval, self._closed
        unsafe = self._fork_unsafe
        self._init_state()
        self._disabled, self._disabled_reason, self._disabled_message = disabled  # a refused key stays refused
        if unsafe and not self._disabled:
            # Forked during a request that could not be stopped: locks inside urllib, OpenSSL or the resolver
            # may be held by a thread this process does not have. Never touch the network from here.
            self._disabled, self._disabled_reason = "FORK_DURING_REQUEST", "disabled"
            self._disabled_message = ("This process was forked while an SDK request was in progress and could not be "
                                      "stopped, so it does not send SDK events: its network libraries may be unusable. "
                                      "Events are counted as dropped (disabled).")
            try:
                log.warning("solace: %s", self._disabled_message)
            except Exception:
                pass
        self._paused_until, self._min_interval, self._closed = paused, min_interval, closed
        self._thread = None
        self._pid = os.getpid()
        self.process_id = secrets.token_hex(8)

    def _is_sender_thread(self, ident: int) -> bool:
        th = self._thread
        return th is not None and th.ident == ident

    def _track(self, sock: socket.socket) -> None:
        with self._socks_lock:
            self._socks.append(sock)

    def _abort_request(self) -> None:
        """Called by a waiting fork: make the request in progress fail now. shutdown() (not close()) wakes a
        connect, TLS handshake or read blocked in another thread, and never touches a reused descriptor."""
        with self._socks_lock:
            socks = list(self._socks)
        for s in socks:
            try:
                socket.socket.shutdown(s, socket.SHUT_RDWR)
            except OSError:
                pass

    def _open_socket(self, address: Any, timeout: Any = socket._GLOBAL_DEFAULT_TIMEOUT, source_address: Any = None) -> socket.socket:
        """socket.create_connection, with each socket known to the transport before it connects."""
        host, port = address
        err: Optional[OSError] = None
        for af, socktype, proto, _, sa in socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM):
            if self._aborting:
                raise ConnectionAbortedError("aborted for a fork")
            sock = socket.socket(af, socktype, proto)
            self._track(sock)
            try:
                if timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                    sock.settimeout(timeout)
                if source_address:
                    sock.bind(source_address)
                sock.connect(sa)
                return sock
            except OSError as e:
                err = e
                sock.close()
        raise err if err is not None else OSError("getaddrinfo returned an empty list")

    # ------------------------------------------------------------------ queueing

    def enqueue(self, event: dict) -> None:
        with self._lock:
            if self._closed:
                self._drop_locked("shutdown", [event])
                return
            if self._disabled:
                self._drop_locked(self._disabled_reason or "auth", [event])
                return
            if time.monotonic() < self._paused_until:
                self._drop_locked("quota", [event])
                return
            if len(self._q) >= self.max_queue:
                # Keep run completions: a run.end evicts the oldest other event instead of being lost.
                victim = next((e for e in self._q if e["type"] != "run.end"), None) if event["type"] == "run.end" else None
                if victim is None:
                    self._drop_locked("queue_full", [event])
                    return
                self._q.remove(victim)
                self._drop_locked("queue_full", [victim])
            self._q.append(event)
            self.stats.queued += 1
            self._ensure_thread_locked()
            if len(self._q) >= self.max_batch or event["type"] == "run.end":
                self._wake.notify()

    def pending(self) -> int:
        with self._lock:
            return len(self._q) + self._inflight

    def flush(self, timeout: Optional[float]) -> bool:
        """Send everything queued now. True when nothing is pending afterwards."""
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._lock:
            if self._q:
                self._ensure_thread_locked()
            self._flush_requested = True
            self._wake.notify()
            while self._q or self._inflight:
                if self._thread is None or not self._thread.is_alive():
                    break
                remaining = None if deadline is None else deadline - time.monotonic()
                if remaining is not None and remaining <= 0:
                    break
                self._idle.wait(timeout=remaining if remaining is not None else 0.5)
            return not self._q and not self._inflight

    def close(self, timeout: float, *, grace: float = 0.5) -> None:
        """Flush for up to `timeout` seconds, then stop. Whatever is still queued is counted as `shutdown`.
        A batch waiting to be retried is abandoned at once (and counted); a batch whose request is on the
        wire gets `grace` more seconds, then it is counted as `shutdown` too: this process can no longer
        confirm it, and the sender thread dies with the process."""
        self.flush(timeout)
        with self._lock:
            self._closed = True
            left = list(self._q)
            self._q.clear()
            if left:
                self._drop_locked("shutdown", left)
            self._wake.notify_all()
            deadline = time.monotonic() + max(0.0, grace)
            while self._inflight and self._thread is not None and self._thread.is_alive():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._idle.wait(timeout=remaining)
            if self._inflight and not self._abandoned:
                self._abandoned = True
                self._drop_locked("shutdown", list(self._inflight_batch))

    # ------------------------------------------------------------------ sending

    def _loop(self) -> None:
        while True:
            with self._lock:
                while not self._closed:
                    if self._q and (self._flush_requested or len(self._q) >= self.max_batch):
                        break
                    if self._q and time.monotonic() - self._last_send >= self._min_interval:
                        break
                    if not self._q:
                        self._flush_requested = False
                        self._idle.notify_all()
                    wait = self._min_interval - (time.monotonic() - self._last_send) if self._q else self.flush_interval
                    self._wake.wait(timeout=max(0.05, wait))
                if self._closed:
                    self._idle.notify_all()
                    return
                batch = self._take_batch_locked()
                self._inflight = len(batch)
                self._inflight_batch = batch
            try:
                self._send(batch)
            except Exception as e:  # never let the sender thread die
                self._record_error(DeliveryError("network", None, None, f"unexpected: {type(e).__name__}"))
                with self._lock:
                    self._drop_locked("retries_exhausted", batch)
            finally:
                with self._lock:
                    self._inflight = 0
                    self._inflight_batch = []
                    self._last_send = time.monotonic()
                    if not self._q:
                        self._flush_requested = False
                    self._idle.notify_all()

    def _take_batch_locked(self) -> List[dict]:
        batch: List[dict] = []
        size = 600
        while self._q and len(batch) < self.max_batch:
            n = len(json.dumps(self._q[0], separators=(",", ":"))) + 1
            if batch and size + n > MAX_BODY_BYTES:
                break
            batch.append(self._q.popleft())
            size += n
        return batch

    def _envelope(self, batch: List[dict]) -> bytes:
        with self._lock:
            dropped = {k: v for k, v in self.stats.dropped.items() if v}
            sent = self.stats.sent
        body = {
            "schema": SCHEMA,
            "sdk": {"name": SDK_NAME, "version": __version__},
            "sent_at": _now_iso(),
            "capture": self.capture,
            "delivery": {"process_id": self.process_id, "sent_events": sent, "dropped": dropped},
            "events": batch,
        }
        return json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")

    def _retry_delay(self, attempt: int, retry_after: Optional[float]) -> float:
        if retry_after:
            return min(RETRY_AFTER_CAP, max(0.0, retry_after))
        return random.uniform(0, min(BACKOFF_CAP, BACKOFF_BASE * (2 ** (attempt - 1))))

    def _wait_or_closed(self, delay: float) -> bool:
        """Wait `delay` seconds unless close() is called first. True when closed."""
        deadline = time.monotonic() + delay
        with self._lock:
            while not self._closed:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._wake.wait(timeout=remaining)
            return True

    def _send(self, batch: List[dict]) -> None:
        attempt = 0
        while True:
            if self._disabled:
                with self._lock:
                    self._drop_locked(self._disabled_reason or "auth", batch)
                return
            status, payload, retry_after = self._post(self._envelope(batch))
            with self._lock:
                if self._abandoned:  # close() already counted this batch as `shutdown`
                    return
                self.stats.requests += 1
            if status == 200 and isinstance(payload, dict):
                self._handle_ok(batch, payload)
                return
            code = (payload or {}).get("error", {}).get("code") if isinstance(payload, dict) else None
            message = (payload or {}).get("error", {}).get("message", "") if isinstance(payload, dict) else ""
            with self._lock:
                self.stats.failed_requests += 1
            if status in (401, 403) or (status == 404 and code == "INGEST_DISABLED"):
                reason, advice = _REFUSALS.get(code or "", ("auth", "The server refused the ingestion key (HTTP {status}). Check SOLACE_INGEST_KEY."))
                advice = advice.format(url=self.url, status=status)
                self._record_error(DeliveryError(reason, status, code, advice))
                with self._lock:
                    self._disabled = code or str(status)
                    self._disabled_reason = reason
                    self._disabled_message = advice
                    self._drop_locked(reason, batch)
                    left = list(self._q)
                    self._q.clear()
                    if left:
                        self._drop_locked(reason, left)
                log.error("solace: %s %s: %s Sending is stopped for this process; later events are counted as dropped (%s).", status, code or "", advice, reason)
                return
            if status == 413 and len(batch) > 1:
                half = len(batch) // 2
                self._send(batch[:half])
                self._send(batch[half:])
                return
            if status == 413:
                self._record_error(DeliveryError("rejected", status, code, message))
                with self._lock:
                    self._drop_locked("oversize", batch)
                return
            if status in (429, 503) and code in ("QUOTA_EXCEEDED", "INGEST_PAUSED"):
                self._record_error(DeliveryError("quota", status, code, message))
                with self._lock:
                    self._paused_until = time.monotonic() + (retry_after or 60)
                    self._drop_locked("quota", batch)
                return
            if status is None and code == "FORK_ABORTED":
                self._record_error(DeliveryError("network", None, code, message))
                with self._lock:
                    self.stats.fork_aborted_requests += 1
                continue  # retry at once, once the fork is done; not counted against max_retries
            retryable = status is None or status >= 500 or status in RETRYABLE_STATUS
            if not retryable:
                self._record_error(DeliveryError("rejected", status, code, message or f"HTTP {status}"))
                with self._lock:
                    self._drop_locked("rejected", batch)
                return
            self._record_error(DeliveryError("network" if status is None else "http", status, code, message or "request failed"))
            if attempt >= self.max_retries:
                with self._lock:
                    self._drop_locked("retries_exhausted", batch)
                return
            attempt += 1
            with self._lock:
                self.stats.retries += 1
            if self._wait_or_closed(self._retry_delay(attempt, retry_after)):
                with self._lock:
                    if not self._abandoned:
                        self._drop_locked("shutdown", batch)
                return

    def _post(self, body: bytes):
        req = urllib.request.Request(
            self.url,
            data=body,
            method="POST",
            headers={
                "content-type": "application/json",
                "authorization": f"Bearer {self.api_key}",
                "user-agent": f"{SDK_NAME}/{__version__}",
            },
        )
        while self._fork_waiting:  # let a waiting fork go first (it waits at most FORK_WAIT + FORK_ABORT_WAIT)
            time.sleep(0.001)
        with self._io:
            try:
                if self._opener is None:  # urllib's defaults (proxies from the environment), with our connections
                    self._opener = urllib.request.build_opener(_HTTPHandler(self), _HTTPSHandler(self))
                result = self._post_once(req)
                status, payload = result[0], result[1]
                if self._aborting and (status is None or (status == 200 and not isinstance(payload, dict))):
                    return None, {"error": {"code": "FORK_ABORTED", "message": "request aborted so that a fork could go ahead safely; retrying"}}, None
                return result
            finally:
                with self._socks_lock:
                    del self._socks[:]

    def _post_once(self, req: urllib.request.Request):
        try:
            with self._opener.open(req, timeout=self.timeout) as res:  # type: ignore[union-attr]
                return res.status, _json(res.read()), _retry_after(res.headers.get("retry-after"))
        except urllib.error.HTTPError as e:
            try:
                data = e.read()
            except Exception:
                data = b""
            return e.code, _json(data), _retry_after(e.headers.get("retry-after") if e.headers else None)
        except Exception as e:  # network errors, timeouts
            return None, {"error": {"code": type(e).__name__, "message": str(e)[:200]}}, None

    def _handle_ok(self, batch: List[dict], payload: Dict[str, Any]) -> None:
        rejected = payload.get("rejected") or []
        bad = []
        for r in rejected:
            i = r.get("index")
            if isinstance(i, int) and 0 <= i < len(batch):
                bad.append(batch[i])
        with self._lock:
            self.stats.sent += int(payload.get("accepted", 0)) + int(payload.get("duplicates", 0))
            self.stats.duplicates += int(payload.get("duplicates", 0))
            self.stats.last_success_at = time.time()
            mi = payload.get("min_flush_interval_ms")
            if isinstance(mi, (int, float)) and mi > 0:
                self._min_interval = max(self.flush_interval, mi / 1000.0)
            if bad:
                self._drop_locked("rejected", bad)
        if rejected:
            codes = sorted({str(r.get("code")) for r in rejected})
            self._record_error(DeliveryError("rejected", 200, ",".join(codes), f"{len(rejected)} event(s) rejected: {rejected[0].get('message', '')}"))

    # ------------------------------------------------------------------ observability

    def _drop_locked(self, reason: str, events: List[dict]) -> None:
        if not events:
            return
        self.stats.dropped[reason] = self.stats.dropped.get(reason, 0) + len(events)
        per_run: Dict[str, int] = {}
        for e in events:
            per_run[e.get("run_id", "")] = per_run.get(e.get("run_id", ""), 0) + 1
        for run_id, n in per_run.items():
            self.on_run_drop(run_id, n)
        self._pending_summary[reason] = self._pending_summary.get(reason, 0) + len(events)
        now = time.monotonic()
        first = reason not in self._warned
        if first or now - self._warned[reason] >= 60:
            n = self._pending_summary.pop(reason)
            self._warned[reason] = now
            log.warning("solace: %d event(s) not delivered (%s)%s", n, reason, "" if first else " in the last minute")
        if self.on_drop:
            try:
                self.on_drop(reason, list(events))
            except Exception:
                log.exception("solace: on_drop callback failed")

    def _record_error(self, err: DeliveryError) -> None:
        with self._lock:
            self.stats.last_error = f"{err.kind}: {err.status or '-'} {err.code or ''} {err.message}".strip()
            self.stats.last_error_at = time.time()
        if self.on_error:
            try:
                self.on_error(err)
            except Exception:
                log.exception("solace: on_error callback failed")

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            s = self.stats
            return {
                "queued": s.queued,
                "pending": len(self._q) + self._inflight,
                "sent": s.sent,
                "duplicates": s.duplicates,
                "requests": s.requests,
                "failed_requests": s.failed_requests,
                "retries": s.retries,
                "fork_aborted_requests": s.fork_aborted_requests,
                "unsafe_forks": s.unsafe_forks,
                "dropped": dict(s.dropped),
                "dropped_total": sum(s.dropped.values()),
                "last_error": s.last_error,
                "last_error_at": s.last_error_at,
                "last_success_at": s.last_success_at,
                "disabled": self._disabled,
                "disabled_reason": self._disabled_reason,
                "disabled_message": self._disabled_message,
            }


def _json(data: bytes):
    try:
        return json.loads(data.decode("utf-8")) if data else None
    except Exception:
        return None


def _retry_after(v: Optional[str]) -> Optional[float]:
    try:
        return float(v) if v else None
    except ValueError:
        return None


def _now_iso() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int((t % 1) * 1000):03d}Z"
