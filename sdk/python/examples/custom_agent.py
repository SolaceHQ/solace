"""A plain-Python "research" agent instrumented with the Solace SDK. No agent framework is involved.

It shows the instrumentation patterns the SDK supports:

- a run with agent name, model and tags, used as a context manager;
- tools recorded with the ``@solace.tool`` decorator, sync and ``async``;
- a flaky async HTTP call retried until it succeeds (Solace recognises the retries);
- explicit tool calls with ``run.tool(...)``: an LLM step, a shell command that exits non-zero;
- a message and a non-fatal error;
- the run failing with an exception (recorded, then re-raised to your code as usual);
- reading the delivery report at the end.

Every tool is simulated (no network, no shell), so the run is deterministic. Content capture is off
unless SOLACE_CAPTURE lists categories, for example ``SOLACE_CAPTURE=inputs,outputs,errors,messages``.

    SOLACE_INGEST_KEY=solace_ik_... SOLACE_ENDPOINT=http://localhost:3000 python examples/custom_agent.py

Prints {"flush": ..., "stats": ...} as JSON on the last line. Exits 0 when everything was delivered,
2 otherwise, including when no key is set (the SDK itself never raises into this code).
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import solace_sdk as solace  # noqa: E402

FILES = {"notes/q3.md": "Revenue grew 12% quarter on quarter."}
_flaky = {"left": 2}


@solace.tool(kind="file")
def read_file(path: str) -> str:
    if path not in FILES:
        raise FileNotFoundError(2, f"No such file: '{path}'")
    return FILES[path]


@solace.tool(kind="http")
async def fetch(url: str, headers: dict) -> str:
    await asyncio.sleep(0.01)
    if _flaky["left"]:
        _flaky["left"] -= 1
        raise ConnectionError(f"Connection reset by peer: {url}")
    return '{"rate": 1.08}'


class TaskFailed(Exception):
    pass


async def research(run: "solace.Run") -> None:
    run.message("user", "Summarise Q3 revenue and convert it to EUR.")
    notes = read_file("notes/q3.md")
    try:
        read_file("notes/q4.md")
    except FileNotFoundError:
        run.error(error_type="MissingSource", message="Q4 notes not found; continuing with Q3 only")
    headers = {"Authorization": "Bearer sk-live-7d1e2f3a4b5c6d7e8f9a0b1c"}  # a fake secret: redacted before sending
    for _ in range(3):
        try:
            await fetch("https://fx.example/api/rates?pair=USD-EUR", headers)
            break
        except ConnectionError:
            continue
    with run.tool("summarise", kind="llm", input=notes) as call:
        call.set_output("Q3 revenue grew 12%; EUR figures pending a verified rate.")
    with run.tool("publish_report", kind="shell", target="make publish") as call:
        call.set_output("error: missing credentials for the report bucket")
        call.set_exit_code(2)
    raise TaskFailed("could not publish the report")


def main() -> int:
    capture = [c for c in os.environ.get("SOLACE_CAPTURE", "").split(",") if c]
    solace.init(capture=capture, flush_interval=0.2)
    try:
        with solace.run(os.environ.get("DEMO_RUN_NAME", "research: Q3 revenue summary"), agent="research-bot", model="example-model", tags={"env": "local"}) as run:
            asyncio.run(research(run))
    except TaskFailed:
        pass  # the run is already recorded as failed
    result = solace.flush(timeout=20)
    s = solace.stats()
    keep = ("enabled", "sent", "retries", "dropped", "dropped_total", "capture", "last_error", "disabled", "disabled_reason", "disabled_message")
    print(json.dumps({"flush": result, "stats": {k: s.get(k) for k in keep}}))
    solace.shutdown()
    return 0 if s["enabled"] and result["dropped"] == 0 and result["pending"] == 0 else 2


if __name__ == "__main__":
    sys.exit(main())
