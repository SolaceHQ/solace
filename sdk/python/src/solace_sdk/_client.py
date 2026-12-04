"""Runs, tool calls and the client that turns them into solace.ingest.v1 events."""
from __future__ import annotations

import atexit
import contextvars
import errno as _errno
import functools
import hashlib
import hmac
import inspect
import logging
import os
import re
import secrets
import threading
import time
import uuid
import weakref
from typing import Any, Callable, Dict, Iterable, List, Optional, Union

from ._redact import Redactor, Sanitizer
from ._transport import DeliveryError, Transport

log = logging.getLogger("solace")

CATEGORIES = ("inputs", "outputs", "errors", "messages")
TOOL_KINDS = ("function", "shell", "http", "file", "llm", "other")
DEFAULT_ENDPOINT = "https://www.solace.fast"

_current_run: contextvars.ContextVar[Optional["Run"]] = contextvars.ContextVar("solace_current_run", default=None)
_clients: "weakref.WeakSet[Client]" = weakref.WeakSet()


class SolaceDeliveryError(Exception):
    """Raised by flush() in strict mode when events could not be delivered."""

    def __init__(self, result: Dict[str, Any]) -> None:
        super().__init__(f"Solace delivery incomplete: {result}")
        self.result = result


def _iso(t: Optional[float] = None) -> str:
    t = time.time() if t is None else t
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int((t % 1) * 1_000_000):06d}Z"


def _error_info(exc: Optional[BaseException], *, type_: Optional[str], code: Optional[str], message: Optional[str]) -> Dict[str, str]:
    """Structural error fields. The message is content: callers add it only when errors are captured."""
    info: Dict[str, str] = {}
    if exc is not None:
        info["type"] = type(exc).__name__
        en = getattr(exc, "errno", None)
        c = getattr(exc, "code", None)
        if isinstance(en, int) and en in _errno.errorcode:
            info["code"] = _errno.errorcode[en]
        elif isinstance(c, (str, int)) and not isinstance(c, bool) and str(c):
            info["code"] = str(c)
    if type_:
        info["type"] = type_
    if code:
        info["code"] = code
    if message:
        info["message"] = message
    return info


class Client:
    """Holds settings and the delivery queue. Create one with solace_sdk.init()."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        endpoint: Optional[str] = None,
        *,
        capture_content: bool = False,
        capture: Optional[Iterable[str]] = None,
        redact: bool = True,
        redactors: Iterable[Redactor] = (),
        max_content_chars: int = 4_000,
        flush_interval: float = 10.0,
        max_batch: int = 200,
        max_queue: int = 10_000,
        timeout: float = 10.0,
        max_retries: int = 5,
        strict: bool = False,
        on_error: Optional[Callable[[DeliveryError], None]] = None,
        on_drop: Optional[Callable[[str, List[dict]], None]] = None,
        agent: Optional[str] = None,
        enabled: bool = True,
        _start_thread: bool = True,
    ) -> None:
        key = api_key or os.environ.get("SOLACE_INGEST_KEY") or ""
        self.endpoint = (endpoint or os.environ.get("SOLACE_ENDPOINT") or DEFAULT_ENDPOINT).rstrip("/")
        if capture is not None:
            unknown = set(capture) - set(CATEGORIES)
            if unknown:
                raise ValueError(f"Unknown capture categories {sorted(unknown)}; use {list(CATEGORIES)}.")
            chosen = set(capture)
        else:
            chosen = set(CATEGORIES) if capture_content else set()
        self.capture = {c: c in chosen for c in CATEGORIES}
        self.sanitize = Sanitizer(redact, redactors, max(200, min(max_content_chars, 8_000)))
        self.strict = strict
        self.agent = agent
        self.process_id = secrets.token_hex(8)
        self._pid = os.getpid()
        self._runs: Dict[str, "Run"] = {}
        self._runs_lock = threading.Lock()
        self._flush_mark = {"sent": 0, "dropped": 0}
        self._foreign_warned = False
        _clients.add(self)
        self.enabled = bool(enabled and key)
        if enabled and not key:
            log.warning("solace: no ingestion key (set SOLACE_INGEST_KEY or pass api_key). The SDK is disabled; nothing will be sent.")
        if not redact and any(self.capture.values()):
            log.warning("solace: content capture is on and redaction is off. Captured text is sent as is.")
        self.transport: Optional[Transport] = (
            Transport(
                api_key=key,
                endpoint=self.endpoint,
                capture=self.capture,
                process_id=self.process_id,
                flush_interval=flush_interval,
                max_batch=max_batch,
                max_queue=max_queue,
                timeout=timeout,
                max_retries=max_retries,
                on_error=on_error,
                on_drop=on_drop,
                on_run_drop=self._run_drop,
                start_thread=_start_thread,
            )
            if self.enabled
            else None
        )

    # -------------------------------------------------------------- runs

    def run(self, name: str, *, agent: Optional[str] = None, model: Optional[str] = None, tags: Optional[Dict[str, str]] = None, run_id: Optional[str] = None, flush_timeout: Optional[float] = None) -> "Run":
        """`flush_timeout`: when the run ends, wait up to this many seconds for its events to be delivered
        (useful in short-lived jobs and serverless functions). By default ending a run never blocks."""
        return Run(self, name, agent=agent or self.agent, model=model, tags=tags, run_id=run_id, flush_timeout=flush_timeout)

    def _reinit_after_fork(self) -> None:
        """In a forked child: new locks and a new process id. Runs started in the parent stay the parent's."""
        if os.getpid() == self._pid:
            return
        self._pid = os.getpid()
        self._runs_lock = threading.Lock()
        self._runs = {}
        self._flush_mark = {"sent": 0, "dropped": 0}
        self._foreign_warned = False
        if self.transport is not None:
            self.transport._reinit_after_fork()  # idempotent; normally already done by its own fork hook
            self.process_id = self.transport.process_id
        else:
            self.process_id = secrets.token_hex(8)

    def _warn_foreign(self, run: "Run") -> None:
        if not self._foreign_warned:
            self._foreign_warned = True
            log.warning(
                "solace: run %r was started in another process (before os.fork()). Its events are not recorded "
                "from this child, and only the parent can end it. Start a new run in the child.",
                run.name,
            )

    def _run_drop(self, run_id: str, n: int) -> None:
        with self._runs_lock:
            r = self._runs.get(run_id)
        if r is not None:
            with r._lock:
                r._dropped += n

    def _emit(self, event: Dict[str, Any]) -> None:
        if self.transport is not None:
            self.transport.enqueue(event)

    # -------------------------------------------------------------- delivery

    def stats(self) -> Dict[str, Any]:
        base: Dict[str, Any] = {"enabled": self.enabled, "endpoint": self.endpoint, "capture": dict(self.capture), "process_id": self.process_id}
        if self.transport is None:
            return {**base, "queued": 0, "pending": 0, "sent": 0, "dropped": {}, "dropped_total": 0, "last_error": None}
        return {**base, **self.transport.snapshot()}

    def flush(self, timeout: Optional[float] = 10.0) -> Dict[str, int]:
        """Send everything queued now. Returns what was delivered and dropped since the last flush, and what is still pending."""
        if self.transport is None:
            return {"delivered": 0, "pending": 0, "dropped": 0}
        self.transport.flush(timeout)
        s = self.transport.snapshot()
        result = {"delivered": s["sent"] - self._flush_mark["sent"], "pending": s["pending"], "dropped": s["dropped_total"] - self._flush_mark["dropped"]}
        self._flush_mark = {"sent": s["sent"], "dropped": s["dropped_total"]}
        if self.strict and (result["dropped"] or result["pending"]):
            raise SolaceDeliveryError(result)
        return result

    def shutdown(self, timeout: float = 5.0) -> Dict[str, int]:
        """Flush, stop the sender, and log a summary if anything could not be delivered."""
        if self.transport is None:
            return {"delivered": 0, "pending": 0, "dropped": 0}
        strict, self.strict = self.strict, False
        try:
            result = self.flush(timeout)
        finally:
            self.strict = strict
        self.transport.close(0)
        s = self.transport.snapshot()
        if s["dropped_total"]:
            log.warning("solace: %d event(s) were not delivered in this process: %s", s["dropped_total"], {k: v for k, v in s["dropped"].items() if v})
        if strict and (result["dropped"] or result["pending"]):
            raise SolaceDeliveryError(result)
        return result


class Run:
    """One agent run. Use as a context manager, or call start() and end()."""

    def __init__(self, client: Client, name: str, *, agent: Optional[str], model: Optional[str], tags: Optional[Dict[str, str]], run_id: Optional[str], flush_timeout: Optional[float] = None) -> None:
        self.client = client
        self._pid = os.getpid()
        self.flush_timeout = flush_timeout
        self.name = client.sanitize.name(name, 200)
        self.agent = client.sanitize.name(agent, 100) if agent else None
        self.model = model[:100] if model else None
        self.tags = {(re.sub(r"[^a-z0-9_.-]", "_", str(k).lower())[:40] or "tag"): client.sanitize.name(str(v), 200) for k, v in list((tags or {}).items())[:20]}
        self.id = run_id or uuid.uuid4().hex
        self._seq = 0
        self._lock = threading.Lock()
        self._key = secrets.token_bytes(32)  # fingerprint key: per run, never sent
        self._dropped = 0
        self._started = False
        self._ended = False
        self._token: Optional[contextvars.Token] = None
        self._span = 0

    # -------------------------------------------------------------- events

    def _foreign(self) -> bool:
        """True in a process forked after this run was created. Such a run is left alone entirely: its
        sequence numbers belong to the parent, and its lock may have been held by a parent thread."""
        if os.getpid() == self._pid:
            return False
        self.client._warn_foreign(self)
        return True

    def _event(self, type_: str, **fields: Any) -> None:
        if self._foreign():
            return
        with self._lock:
            seq = self._seq
            self._seq += 1
        e = {"event_id": uuid.uuid4().hex, "run_id": self.id, "seq": seq, "ts": _iso(), "type": type_}
        e.update({k: v for k, v in fields.items() if v is not None})
        self.client._emit(e)

    def start(self) -> "Run":
        if self._foreign():
            return self
        with self._lock:
            if self._started:
                return self
            self._started = True
        with self.client._runs_lock:
            self.client._runs[self.id] = self
        self._event("run.start", name=self.name, agent=self.agent, model=self.model, tags=self.tags or None)
        return self

    def end(self, status: str = "succeeded", *, error: Optional[BaseException] = None, error_type: Optional[str] = None, error_code: Optional[str] = None, message: Optional[str] = None, flush_timeout: Optional[float] = None) -> Optional[Dict[str, int]]:
        """End the run once. Later calls are ignored (the first end wins, here as on the server).

        With `flush_timeout` (or the run's own), waits up to that many seconds for everything queued to be
        delivered and returns the flush result; otherwise returns None at once. A run inherited from the
        parent of a forked process is not ended from the child."""
        if status not in ("succeeded", "failed", "cancelled"):
            raise ValueError("status must be 'succeeded', 'failed' or 'cancelled'")
        if self._foreign():
            return None
        with self._lock:  # exactly one run.end, even if several threads end the run at once
            if self._ended:
                return None
            self._ended = True
        if not self._started:
            self.start()
        err = self._error(error, error_type, error_code, message) if (status != "succeeded" and (error or error_type or error_code or message)) else None
        with self._lock:
            dropped = self._dropped
        self._event("run.end", status=status, error=err, dropped=dropped)
        with self.client._runs_lock:
            self.client._runs.pop(self.id, None)
        wait = flush_timeout if flush_timeout is not None else self.flush_timeout
        if wait is not None:
            return self.client.flush(wait)
        return None

    def __enter__(self) -> "Run":
        self.start()
        self._token = _current_run.set(self)
        return self

    def __exit__(self, et, ev, tb) -> bool:
        if self._token is not None:
            _current_run.reset(self._token)
            self._token = None
        if ev is None:
            self.end("succeeded")
        elif isinstance(ev, (KeyboardInterrupt,)) or type(ev).__name__ == "CancelledError":
            self.end("cancelled", error=ev)
        else:
            self.end("failed", error=ev)
        return False

    def _error(self, exc: Optional[BaseException], type_: Optional[str], code: Optional[str], message: Optional[str]) -> Optional[Dict[str, str]]:
        msg = message
        if exc is not None and msg is None:
            msg = str(exc) or None
        info = _error_info(exc, type_=type_, code=code, message=None)
        if msg and self.client.capture["errors"]:
            info["message"] = self.client.sanitize.text(msg, 2_000)
        if "type" in info:
            info["type"] = info["type"][:100]
        if "code" in info:
            info["code"] = info["code"][:100]
        return info or None

    def message(self, role: str, text: str) -> None:
        """A user/assistant/system/tool message. Sent only when messages are captured."""
        if role not in ("user", "assistant", "system", "tool"):
            raise ValueError("role must be user, assistant, system or tool")
        if not self.client.capture["messages"] or not text:
            return
        self._event("message", role=role, text=self.client.sanitize.text(text))

    def error(self, error: Optional[BaseException] = None, *, fatal: bool = False, error_type: Optional[str] = None, error_code: Optional[str] = None, message: Optional[str] = None) -> None:
        """An error that is not the result of one tool call (fatal=True if it ended the run)."""
        info = self._error(error, error_type, error_code, message) or {"type": "Error"}
        self._event("error", error=info, fatal=True if fatal else None)

    def tool(self, name: str, *, kind: str = "function", target: Optional[str] = None, input: Any = None, capture_content: Optional[bool] = None) -> "ToolCall":
        """A tool call, as a context manager. `target` and `input` are sent only when inputs are captured."""
        return ToolCall(self, name, kind=kind, target=target, input=input, capture_content=capture_content)


class ToolCall:
    """One tool call. Exceptions inside it mark it failed (and are re-raised)."""

    def __init__(self, run: Run, name: str, *, kind: str, target: Optional[str], input: Any, capture_content: Optional[bool]) -> None:
        if kind not in TOOL_KINDS:
            raise ValueError(f"kind must be one of {TOOL_KINDS}")
        self.run = run
        self.name = run.client.sanitize.name(name, 100)
        self.kind = kind
        self.target = target
        self.input = input
        self._foreign = os.getpid() != run._pid
        # Per call, capture can only be turned off (so a report's "not captured" statement stays true).
        self._inputs = run.client.capture["inputs"] and capture_content is not False
        self._outputs = run.client.capture["outputs"] and capture_content is not False
        if self._foreign:  # a run inherited across fork: never touch its lock (see Run._foreign)
            self.span_id = f"0-{uuid.uuid4().hex[:8]}"
        else:
            with run._lock:
                run._span += 1
                self.span_id = f"{run._span}-{uuid.uuid4().hex[:8]}"
        self._status: Optional[str] = None
        self._output: Any = None
        self._exit: Optional[int] = None
        self._timed_out = False
        self._rejected_by: Optional[str] = None
        self._err: Optional[Dict[str, str]] = None
        self._done = False

    def _fingerprint(self) -> Optional[str]:
        if self.target is None and self.input is None:
            return None
        try:
            material = f"{self.name}\0{self.target!r}\0{self.input!r}".encode("utf-8", "replace")
        except Exception:  # an unrepresentable input: no fingerprint, never an error in the agent
            return None
        return hmac.new(self.run._key, material, hashlib.sha256).hexdigest()[:32]

    def __enter__(self) -> "ToolCall":
        s = self.run.client.sanitize
        self.run._event(
            "tool.start",
            span_id=self.span_id,
            tool=self.name,
            kind=self.kind,
            target=s.text(self.target, 1_000) if (self._inputs and self.target is not None) else None,
            input=s.text(self.input) if (self._inputs and self.input is not None) else None,
            fingerprint=self._fingerprint(),
        )
        return self

    # Results set inside the block.
    def set_output(self, output: Any) -> None:
        self._output = output

    def set_exit_code(self, code: int) -> None:
        self._exit = int(code)

    def set_timed_out(self) -> None:
        self._timed_out = True

    def reject(self, by: str = "user", reason: Optional[str] = None) -> None:
        if by not in ("user", "policy"):
            raise ValueError("by must be 'user' or 'policy'")
        self._status, self._rejected_by = "rejected", by
        self._err = self.run._error(None, None, None, reason) if reason else None

    def fail(self, error: Optional[BaseException] = None, *, error_type: Optional[str] = None, error_code: Optional[str] = None, message: Optional[str] = None) -> None:
        self._status = "failed"
        self._err = self.run._error(error, error_type, error_code, message)

    def __exit__(self, et, ev, tb) -> bool:
        if ev is not None and self._status is None:
            self.fail(ev)
        self._finish()
        return False

    def _finish(self) -> None:
        if self._done:
            return
        self._done = True
        status = self._status or ("failed" if (self._exit not in (None, 0) or self._timed_out) else "succeeded")
        s = self.run.client.sanitize
        self.run._event(
            "tool.end",
            span_id=self.span_id,
            status=status,
            error=self._err,
            exit_code=self._exit,
            timed_out=True if self._timed_out else None,
            rejected_by=self._rejected_by,
            output=s.text(self._output) if (self._outputs and self._output is not None) else None,
        )


# ------------------------------------------------------------------ module-level API

_client: Optional[Client] = None
_client_lock = threading.Lock()


def _after_fork_in_child() -> None:
    global _client_lock
    _client_lock = threading.Lock()  # another parent thread may have held it during the fork
    for c in list(_clients):
        try:
            c._reinit_after_fork()
        except Exception:  # never break the child process
            pass


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork_in_child)


def init(api_key: Optional[str] = None, endpoint: Optional[str] = None, **options: Any) -> Client:
    """Configure the SDK. Content capture is off and redaction on by default. Returns the client."""
    global _client
    with _client_lock:
        if _client is not None:
            _client.shutdown(timeout=2.0)
        _client = Client(api_key, endpoint, **options)
        return _client


def get_client() -> Client:
    global _client
    with _client_lock:
        if _client is None:
            _client = Client()
        return _client


def run(name: str, **kwargs: Any) -> Run:
    """Start describing a run: `with solace.run("name") as run: ...`"""
    return get_client().run(name, **kwargs)


def current_run() -> Optional[Run]:
    return _current_run.get()


def tool(name: Optional[Union[str, Callable]] = None, *, kind: str = "function", capture_content: Optional[bool] = None):
    """Decorator: record each call of the function as a tool call of the current run.

    The arguments are the call's input (sent only when inputs are captured; always used, locally, for
    the fingerprint) and the return value its output. Outside a run, the function runs unrecorded.
    """

    def wrap(fn: Callable) -> Callable:
        label = name if isinstance(name, str) else getattr(fn, "__name__", "tool")

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def ainner(*args: Any, **kwargs: Any) -> Any:
                r = _current_run.get()
                if r is None:
                    return await fn(*args, **kwargs)
                with r.tool(label, kind=kind, input={"args": args, "kwargs": kwargs} if (args or kwargs) else None, capture_content=capture_content) as call:
                    out = await fn(*args, **kwargs)
                    call.set_output(out)
                    return out

            return ainner

        @functools.wraps(fn)
        def inner(*args: Any, **kwargs: Any) -> Any:
            r = _current_run.get()
            if r is None:
                return fn(*args, **kwargs)
            with r.tool(label, kind=kind, input={"args": args, "kwargs": kwargs} if (args or kwargs) else None, capture_content=capture_content) as call:
                out = fn(*args, **kwargs)
                call.set_output(out)
                return out

        return inner

    return wrap(name) if callable(name) else wrap


def flush(timeout: Optional[float] = 10.0) -> Dict[str, int]:
    return get_client().flush(timeout)


def stats() -> Dict[str, Any]:
    return get_client().stats()


def shutdown(timeout: float = 5.0) -> Dict[str, int]:
    return get_client().shutdown(timeout)


@atexit.register
def _at_exit() -> None:
    c = _client
    if c is not None and c.transport is not None:
        try:
            c.shutdown(timeout=5.0)
        except SolaceDeliveryError:
            pass
        except Exception:
            log.exception("solace: shutdown failed")
