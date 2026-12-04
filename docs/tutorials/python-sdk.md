# Connect a Python agent to Solace: step-by-step guide

This guide connects a Python AI agent to Solace with the Solace Python SDK. You then run the agent
and investigate its runs in the Solace dashboard: the execution timeline, the failed tool calls,
the retries, and the probable root cause.

The guide uses the trip-planner example in
[`sdk/python/examples/trip_planner`](../../sdk/python/examples/trip_planner). Every command and output
below was run end to end against an isolated Solace Preview deployment on 4 December 2026, with
SDK 0.1.0rc1 on Python 3.13. Python 3.11 and 3.12 are also available in the test environment; the
SDK supports Python 3.9 and newer.

## What is not publicly available yet

Read this first. The SDK is an **experimental, invite-only beta**:

| Item | Status today |
| --- | --- |
| `pip install solace-sdk` from PyPI | **Not available.** The package is not on PyPI. Install it from GitHub (step 2). |
| SDK ingestion on the public site (www.solace.fast) | **Not enabled.** Sending events there returns `404 INGEST_DISABLED`, and the **SDK** page is not shown. |
| Ingestion keys | **Invite-only.** The SDK page and key creation appear only on a deployment where ingestion is enabled *and* your workspace is on the beta allowlist. |
| Default branch of `SolaceHQ/solace` | Contains an **older** SDK. Install from the pinned commit below, not from the default branch. |
| Framework integrations (LangChain etc.) | **None.** The SDK works with any Python code; you add the calls yourself. |

Until the beta opens, you can still follow steps 1–4 and run the example without a key. The SDK
disables itself and tells you so (see [Troubleshooting](#troubleshooting)).

## 1. What the SDK does

Your agent calls tools: HTTP APIs, shell commands, a language model. When a run goes wrong, you need
to know which call failed, what it received and returned, whether it was retried, and why the run
ended. The SDK records that structure from inside your process and sends it to Solace. Solace then
builds an investigation of each run.

- **Standard library only.** It has no dependencies and works with any agent code.
- **It never blocks or raises in your code.** Events are batched and sent from a background thread.
  Anything that cannot be delivered is counted and reported.
- **Privacy by default.** Only structure is sent unless you opt in: names, kinds, timings, statuses,
  exit codes and error types. Inputs, outputs, error messages and chat messages are sent only when
  you turn their capture on. Captured text is redacted by the SDK and again by Solace. Both passes
  are pattern-based, so they are not a guarantee.

## 2. Install the SDK

```bash
mkdir trip-planner && cd trip-planner
python3 -m venv .venv && . .venv/bin/activate
pip install "solace-sdk @ git+https://github.com/SolaceHQ/solace.git@9997e1f13bb7a8edcf319eab6d15d2bb5f3c02f0#subdirectory=sdk/python"
python -c "import solace_sdk; print(solace_sdk.__version__)"     # 0.1.0rc1
```

If you have a checkout of the repository, `pip install ./sdk/python` installs the same SDK.

## 3. Get an ingestion key and configure

1. Open your Solace workspace on a deployment where the beta is enabled for you, then open the **SDK**
   tab. The page is marked *Experimental · Invite-only*. If your workspace is not in the beta yet, the
   page offers **Start a workspace** and shows its ID: send that ID to the Solace team to be added.
2. Under **Ingestion keys**, enter a name (for example `trip-planner`) and click **Create key**.
3. Copy the key now. It starts with `solace_ik_` and is **shown only once**. A workspace can have at
   most 3 active keys.
4. Export the key and the deployment URL. The **Quickstart** box on the SDK page shows the endpoint
   for that deployment.

```bash
export SOLACE_INGEST_KEY=solace_ik_...                  # treat it like a password
export SOLACE_ENDPOINT=https://<your Solace deployment>
```

That is the only authentication. The key can only **add** events to its own workspace; it cannot
read anything. Revoke or rotate it on the same page. You can also pass both values in code, with
`solace.init(api_key=..., endpoint=...)`, but environment variables keep the key out of your source.

## 4. Integrate the SDK into an agent

Download [`agent.py`](../../sdk/python/examples/trip_planner/agent.py) or copy it from the
repository. These are the integration points, in order.

**Configure once, at start-up.**

```python
import solace_sdk as solace

solace.init(
    agent="trip-planner",
    capture={"inputs", "outputs", "errors"},   # opt in; the default sends structure only
    flush_interval=1.0,                         # send every second (default 10 s)
)
```

**Track tool calls with a decorator.** Each call made inside a run is recorded with its timing,
status, arguments and return value. An exception marks the call failed and is re-raised unchanged.

```python
@solace.tool(kind="http")
def get_weather(city: str) -> dict:
    ...
```

`kind` is one of `function` (the default), `shell`, `http`, `file`, `llm` or `other`.

**Track a run.** Everything inside the block belongs to one run. The run ends `succeeded`, or `failed`
if an exception escapes the block.

```python
with solace.run("plan a weekend in Lisbon", model="example-model", tags={"env": "tutorial"}) as run:
    plan_trip(run, "Lisbon", happy)
```

**Retries need no extra code.** Call the same tool again after a failure, and Solace links the calls.

```python
for attempt in range(3):
    try:
        weather = get_weather(city)
        break
    except ConnectionError:
        time.sleep(0.5 * (attempt + 1))
```

**Track anything else with an explicit call**, for example a model call, and record its output.

```python
with run.tool("draft_itinerary", kind="llm", input=prompt) as call:
    call.set_output(call_llm(prompt))
```

**Record business errors.** A call that returns normally but failed for your logic:

```python
with run.tool("book_hotel", kind="http", target="POST https://booking.example/v1/bookings",
              input={"hotel": choice["name"]}) as call:
    response = book_hotel(choice["name"], happy)
    call.set_output(response)
    if response["status"] != "confirmed":
        call.fail(error_type="BookingDeclined", error_code=response["code"], message=response["detail"])
        raise BookingFailed(response["detail"])
```

Other calls on a tool call include `call.set_exit_code(code)` for shell commands,
`call.set_timed_out()` and `call.reject()`. To record an error outside any tool, use
`run.error(...)`. `run.message(role, text)` records a chat message, which is sent only if `"messages"`
is captured.

**Wait for delivery before exiting.** The SDK also flushes at exit; calling `flush` lets you check
the result.

```python
result = solace.flush(timeout=15)    # {"delivered": 12, "pending": 0, "dropped": 0}
stats = solace.stats()               # counts, last_error, ...
```

## 5. Run the agent

```bash
python agent.py
```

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

All 12 events of the run reached Solace. `delivery_retries` counts the SDK resending a batch, not your
agent's retries. Run `python agent.py --happy` for a run where everything succeeds (`Trip booked.`).

## 6. Investigate in Solace

1. Open the **SDK** tab. Under **Runs**, both runs appear as *plan a weekend in Lisbon*: one *Ended
   (failed)* and one *Ended (succeeded)*, each with 12 events and delivery *complete*.
2. Click **Open** on the failed run. This opens its investigation, marked *Python SDK (experimental)*.

What the investigation of the failed run shows:

- **Summary.** "The run ended with an error (BookingFailed). Probable cause: POST
  https://booking.example/v1/bookings failed (tool error) and was not resolved. Recovered: the
  get_weather call after 1 failed attempt. 5 tool calls, 2 failed."
- **Probable root cause**, at *medium confidence* and labelled *inferred*. Solace explains why: the
  link between the failed booking and the error is inferred from their order, because the agent does
  not record why it stopped. The evidence links jump to step #4, step #5 and finding f2.
- **Counters.** Events 12 · Tool calls 5 · Failures 2 · Retries 1 · Duration 2.1 s.
- **Findings (3).**
  - *High:* Run ended with an error.
  - *High:* Unresolved failure. The `BookingDeclined CARD_DECLINED` error is shown.
  - *Low:* Recovered failure. `get_weather` failed once with a network error and then succeeded on an
    identical retry, so the failure was transient.
- **Execution timeline.** Each step shows its status, duration, input and output:
  - #0 `get_weather` *Failed*: "ConnectionError - weather.example: connection reset while fetching
    Lisbon".
  - #1 `get_weather` *Succeeded*, tagged **Retry of #0**.
  - #2 `search_hotels` and #3 `draft_itinerary` *Succeeded*, with their inputs and outputs.
  - #4 `book_hotel` *Failed*: "BookingDeclined CARD_DECLINED - The card issuer declined the payment."
  - #5 *Error*: "BookingFailed: The card issuer declined the payment."

  Every claim in the summary and the findings cites the steps and event IDs it is based on.
- **Limitations.** This section states what the investigation cannot see. For example, it is built
  only from instrumented code, messages were not captured, and redaction is not a guarantee.

## Troubleshooting

These outputs were captured from real runs.

| What you see | Cause and fix |
| --- | --- |
| `solace: no ingestion key (set SOLACE_INGEST_KEY or pass api_key). The SDK is disabled; nothing will be sent.` | `SOLACE_INGEST_KEY` is not set in this shell. Your agent still runs normally; the example exits 1. |
| `solace: 401 UNAUTHENTICATED: The ingestion key was refused: it is missing, mistyped or revoked, or its workspace no longer exists.` and `"dropped": 12` | The key is wrong or revoked, or its workspace was deleted. Create a new key on the SDK page. Sending stops for the rest of the process. |
| `disabled: 404 INGEST_DISABLED SDK ingestion is not enabled on the Solace deployment at https://www.solace.fast/api/v1/ingest…` | You are sending to the public site, where the beta is not enabled, or to a deployment without your workspace on the allowlist. Set `SOLACE_ENDPOINT` to the deployment shown on your SDK page. |
| `"pending"` above 0 after `flush` | The endpoint is slow or unreachable. Check the URL and your network, or raise the flush timeout. |
| The run appears with no inputs or outputs | Capture is off by default. Pass `capture={"inputs", "outputs", "errors"}` to `init`. |

For every option and limit, see the [SDK README](../../sdk/python/README.md).
