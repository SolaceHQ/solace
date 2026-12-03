"""A small, deterministic "agent" instrumented with the Solace SDK.

It writes a config file (permission denied once, then succeeds), runs a failing test command, and
ends the run as failed. Content capture stays off (the default), so only structure is sent.

    SOLACE_INGEST_KEY=solace_ik_... SOLACE_ENDPOINT=http://127.0.0.1:3000 python examples/demo_agent.py

Prints the delivery statistics as JSON. Exits non-zero if anything could not be delivered.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import solace_sdk as solace  # noqa: E402


class MaxIterationsReached(Exception):
    pass


def write_config(path: str, attempt: int) -> None:
    if attempt == 0:
        raise PermissionError(13, f"Permission denied: '{path}'")


def main() -> int:
    solace.init(strict=True, flush_interval=0.2)
    run_name = os.environ.get("DEMO_RUN_NAME", "demo: fix the failing build")
    try:
        with solace.run(run_name, agent="demo-agent", model="example-model", tags={"env": "e2e"}) as run:
            for attempt in range(2):
                try:
                    with run.tool("write_file", kind="file", target="/workspace/config.yaml"):
                        write_config("/workspace/config.yaml", attempt)
                    break
                except PermissionError:
                    continue
            with run.tool("bash", kind="shell", target="pytest -q") as call:
                call.set_exit_code(1)
            raise MaxIterationsReached("stopped after the iteration limit")
    except MaxIterationsReached:
        pass
    result = solace.flush(timeout=20)
    print(json.dumps({"flush": result, "stats": solace.stats()}, default=str))
    solace.shutdown()
    return 0 if result["dropped"] == 0 and result["pending"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
