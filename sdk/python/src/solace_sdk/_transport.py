"""Bounded, observable delivery of events to POST /api/v1/ingest (solace.ingest.v1).

- Events go into a bounded in-memory queue; the agent's code never blocks on the network and never
  sees an exception from delivery.
- A daemon thread sends batches every `flush_interval` seconds (and never more often than the server's
  advertised minimum), or sooner when a full batch is waiting or `flush()` is called.
- Network errors, 5xx and 429 RATE_LIMITED are retried with exponential backoff and jitter, honouring
  Retry-After, at most `max_retries` times. Then the batch is dropped as `retries_exhausted`.
- Every event that is not delivered is counted by reason (see DROP_REASONS), attributed to its run, logged
  (first occurrence of each reason, then at most one summary a minute) and passed to `on_drop`.
"""
from __future__ import annotations

import json
import logging
import random
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable, Deque, Dict, List, Optional

from ._version import SDK_NAME, __version__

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

        self._q: Deque[dict] = deque()
        self._lock = threading.RLock()  # reentrant: on_drop callbacks may call stats()
        self._wake = threading.Condition(self._lock)
        self._idle = threading.Condition(self._lock)
        self._inflight = 0
        self._flush_requested = False
        self._closed = False
        self._disabled: Optional[str] = None  # error code, once the server refused this process for good
        self._disabled_reason: Optional[str] = None  # "auth" or "disabled": the drop reason for later events
        self._disabled_message: Optional[str] = None
        self._paused_until = 0.0  # quota / capacity pause
        self._min_interval = flush_interval
        self._last_send = 0.0
        self.stats = _Stats()
        self._warned: Dict[str, float] = {}
        self._pending_summary: Dict[str, int] = {}
        self._thread: Optional[threading.Thread] = None
        if start_thread:
            self._thread = threading.Thread(target=self._loop, name="solace-sdk-sender", daemon=True)
            self._thread.start()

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
            if len(self._q) >= self.max_batch:
                self._wake.notify()

    def pending(self) -> int:
        with self._lock:
            return len(self._q) + self._inflight

    def flush(self, timeout: Optional[float]) -> bool:
        """Send everything queued now. True when nothing is pending afterwards."""
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._lock:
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

    def close(self, timeout: float) -> None:
        self.flush(timeout)
        with self._lock:
            self._closed = True
            left = list(self._q)
            self._q.clear()
            if left:
                self._drop_locked("shutdown", left)
            self._wake.notify()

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
            try:
                self._send(batch)
            except Exception as e:  # never let the sender thread die
                self._record_error(DeliveryError("network", None, None, f"unexpected: {type(e).__name__}"))
                with self._lock:
                    self._drop_locked("retries_exhausted", batch)
            finally:
                with self._lock:
                    self._inflight = 0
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

    def _send(self, batch: List[dict]) -> None:
        attempt = 0
        while True:
            if self._disabled:
                with self._lock:
                    self._drop_locked(self._disabled_reason or "auth", batch)
                return
            status, payload, retry_after = self._post(self._envelope(batch))
            with self._lock:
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
            retryable = status is None or status >= 500 or status == 429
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
                closed = self._closed
            delay = min(60.0, retry_after if retry_after else (2 ** (attempt - 1)) * (0.5 + random.random()))
            if closed:
                delay = min(delay, 1.0)
            time.sleep(delay)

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
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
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
