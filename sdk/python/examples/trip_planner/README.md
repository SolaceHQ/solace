# Trip planner: a Python agent connected to Solace

A small, self-contained Python agent instrumented with the Solace SDK. It is the example used in the
[Python SDK tutorial](../../../../docs/tutorials/python-sdk.md).

The agent plans a weekend trip:

1. It checks the weather. The simulated weather service drops the first request, so the agent retries.
2. It searches hotels.
3. It asks a language model to draft an itinerary. The model is simulated.
4. It books the cheapest hotel. By default the booking is declined, so the run fails.

Every external service is simulated, so you need no API key other than your Solace ingestion key, and
every run behaves the same way.

> **Availability.** The Solace SDK is an **experimental, invite-only beta**. It is not on PyPI, and
> ingestion is not enabled on the public Solace site yet. To send events you need an ingestion key
> and a Solace deployment where SDK ingestion is enabled for your workspace. See
> [What is not publicly available yet](../../../../docs/tutorials/python-sdk.md#what-is-not-publicly-available-yet).

## Run it

```bash
python3 -m venv .venv && . .venv/bin/activate      # Python 3.9 or newer
pip install -r requirements.txt                    # installs the SDK from GitHub, pinned
cp .env.example .env                               # then put your key and endpoint in .env
set -a; . ./.env; set +a

python agent.py            # the booking is declined, so the run fails
python agent.py --happy    # every step succeeds
```

Expected output of `python agent.py`:

```text
Booking failed: The card issuer declined the payment.
{
  "flush": {
    "delivered": 12,
    "pending": 0,
    "dropped": 0
  },
  "sent": 12,
  "delivery_retries": 0,
  "dropped": 0,
  "last_error": null
}
```

The exit code is 0 when every event reached Solace and 1 otherwise; the reason is printed. Then open
the **SDK** page in Solace, find the run under **Runs** and click **Open** to see its investigation.

## What each SDK call does

| Code in `agent.py` | What Solace records |
| --- | --- |
| `solace.init(agent=..., capture={...})` | Configuration only. The key and endpoint come from `SOLACE_INGEST_KEY` and `SOLACE_ENDPOINT`. |
| `with solace.run("plan a weekend in Lisbon", ...)` | One run. It ends `succeeded`, or `failed` if an exception escapes the block. |
| `@solace.tool(kind="http")` | One tool call each time the function is called inside a run: timing, status, arguments (input) and return value (output). A raised exception marks the call failed and is re-raised. |
| The `get_weather` retry loop | Two calls to the same tool. Solace links them as "Retry of #0". |
| `with run.tool("draft_itinerary", kind="llm", input=prompt) as call:` / `call.set_output(...)` | An explicit tool call, for code that is not a decorated function. |
| `call.fail(error_type=..., error_code=..., message=...)` | A call that returned normally but failed for your business logic. |
| `solace.flush(timeout=15)` / `solace.stats()` | Waits for delivery and reports what was delivered, pending or dropped. |

Content capture is **off by default**: only structure is sent (names, kinds, timings, statuses, error
types). This example opts in to `inputs`, `outputs` and `errors` so the investigation shows them.
Captured text is redacted before it is sent. Redaction is pattern-based, so it is not a guarantee.

## Use it with your own agent

Replace `get_weather`, `search_hotels`, `call_llm` and `book_hotel` with your real code. The Solace
calls do not change.
