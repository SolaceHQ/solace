"""Solace SDK for Python (experimental, invite-only beta). Works with any Python agent; no framework
integration is required or provided.

Send your agent's runs to Solace and investigate them alongside your other agents::

    import solace_sdk as solace

    solace.init()  # reads SOLACE_INGEST_KEY and SOLACE_ENDPOINT
    with solace.run("fix failing tests", agent="builder") as run:
        with run.tool("pytest", kind="shell") as call:
            call.set_exit_code(subprocess.run(["pytest", "-q"]).returncode)

Content capture is OFF by default: only structure is sent (names, kinds, timings, statuses, exit
codes, error types). Turn categories on explicitly with ``capture={"inputs", "outputs", "errors",
"messages"}`` or ``capture_content=True``. Captured text is redacted by the SDK before sending (on by
default) and again by the Solace server before storing; both passes are pattern-based and can miss
secrets, so neither is a guarantee.

Delivery never blocks or raises in your code. What could not be delivered is counted
(``solace.stats()``), logged to the ``solace`` logger, passed to ``on_drop``, and returned by
``solace.flush()``; with ``strict=True``, ``flush()`` raises :class:`SolaceDeliveryError`. A refused key
is reported as ``auth``; ingestion that is not enabled (deployment or workspace) as ``disabled``.
"""
from ._client import (
    CATEGORIES,
    Client,
    Run,
    SolaceDeliveryError,
    ToolCall,
    current_run,
    flush,
    get_client,
    init,
    run,
    shutdown,
    stats,
    tool,
)
from ._redact import REDACTED, redact
from ._transport import DROP_REASONS, DeliveryError
from ._version import __version__

__all__ = [
    "CATEGORIES",
    "DROP_REASONS",
    "REDACTED",
    "Client",
    "DeliveryError",
    "Run",
    "SolaceDeliveryError",
    "ToolCall",
    "__version__",
    "current_run",
    "flush",
    "get_client",
    "init",
    "redact",
    "run",
    "shutdown",
    "stats",
    "tool",
]
