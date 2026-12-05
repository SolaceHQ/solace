# Connect a Python agent to Solace: step-by-step guide

This guide connects a Python AI agent to Solace with the Solace Python SDK. You run the agent, then
investigate its runs in the Solace dashboard: the execution timeline, the failed tool calls, the
retries and the probable root cause. It takes about 15 minutes.

You will use a small example agent, a trip planner, whose outside services are simulated. Once it
works, you replace the simulated parts with your own code.

Every step has commands for **macOS and Linux** (bash or zsh) and for **Windows PowerShell**.

## Before you start

You need:

- **Python 3.9 or newer.** Check with `python3 --version` (macOS and Linux) or `python --version`
  (Windows). On Windows, if `python` is not found, use `py` instead.
- **Git**, installed and on your `PATH`. pip uses it to fetch the SDK from GitHub. Check with
  `git --version`. If it is missing, install it from https://git-scm.com/downloads.
- **A Solace workspace with SDK ingestion enabled.** It takes one click on https://www.solace.fast/app/sdk,
  no account needed. See [step 4](#4-get-access-and-an-ingestion-key).

By enabling SDK ingestion you accept Solace's [terms](https://www.solace.fast/terms) and
[privacy policy](https://www.solace.fast/privacy). The SDK and the example agent are licensed under Apache-2.0 ([`sdk/python/LICENSE`](../../sdk/python/LICENSE)).

## What is not publicly available yet

The SDK is an **experimental public beta**:

| Item | Status |
| --- | --- |
| `pip install solace-sdk` from PyPI | **Not available.** Install from GitHub ([step 3](#3-install-the-sdk)). |
| SDK release tag `sdk-v0.1.0rc2` | **Available.** Tagged and verified on 2026-12-05; the install and download commands below use it. |
| Ingestion keys | **Self-serve.** On the SDK page, accept the terms and enable SDK ingestion for your workspace, then create a key. Sign-ups are capped per day and in total; if they are full, the page says so. |
| SDK ingestion on the public site (www.solace.fast) | **Enabled** (since 2026-12-05). Quotas and service-wide capacity limits apply; see [docs/ingestion.md](../ingestion.md#quotas-and-retention). |
| Framework integrations (LangChain and others) | **None.** The SDK works with any Python code; you add the calls yourself. |
| Windows and macOS | **Not yet tested on those platforms.** This guide was run on Linux. The PowerShell and macOS commands follow each platform's documented behaviour; if one fails for you, see [Troubleshooting](#troubleshooting) and tell the Solace team. |

Without a key you can still do steps 1 to 3, 6 and 7: the SDK disables itself, says so, and your
agent runs normally (see [Troubleshooting](#troubleshooting)).

## 1. What the SDK does

Your agent calls tools: HTTP APIs, shell commands, a language model. When a run goes wrong, you need
to know which call failed, what it received and returned, whether it was retried, and why the run
ended. The SDK records that from inside your process and sends it to Solace, which builds an
investigation of each run.

- **Standard library only.** No dependencies, and no framework required.
- **It never blocks or raises in your code.** Events are batched and sent from a background thread.
  Anything that cannot be delivered is counted and reported.
- **Privacy by default.** Only structure is sent unless you opt in: names, kinds, timings, statuses,
  exit codes and error types. Inputs, outputs, error messages and chat messages are sent only for the
  categories you turn on. Captured text is redacted by the SDK and again by Solace. Both passes are
  pattern-based, so they can miss secrets and are not a guarantee.

## 2. Get the example

Create a folder and download the three example files.

macOS and Linux:

```bash
mkdir trip-planner && cd trip-planner
BASE=https://raw.githubusercontent.com/SolaceHQ/solace/sdk-v0.1.0rc2/sdk/python/examples/trip_planner
for f in agent.py requirements.txt .env.example; do curl -fsSLO "$BASE/$f"; done
```

Windows PowerShell:

```powershell
mkdir trip-planner; cd trip-planner
$base = "https://raw.githubusercontent.com/SolaceHQ/solace/sdk-v0.1.0rc2/sdk/python/examples/trip_planner"
foreach ($f in "agent.py", "requirements.txt", ".env.example") { Invoke-WebRequest "$base/$f" -OutFile $f }
```

You now have:

- `agent.py`: the agent, already instrumented.
- `requirements.txt`: the SDK, pinned to the release tag.
- `.env.example`: a template for your settings.

## 3. Install the SDK

Create a virtual environment and install the requirements.

macOS and Linux:

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
python -c "import solace_sdk; print(solace_sdk.__version__)"
```

Windows PowerShell:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -c "import solace_sdk; print(solace_sdk.__version__)"
```

The last command prints `0.1.0rc2`. If PowerShell refuses to run `Activate.ps1` ("running scripts is
disabled on this system"), allow it for this window only with
`Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`, then activate again.

To add the SDK to an existing project instead, run the same command in any shell:

```bash
pip install "solace-sdk @ git+https://github.com/SolaceHQ/solace.git@sdk-v0.1.0rc2#subdirectory=sdk/python"
```

## 4. Get access and an ingestion key

Solace has no accounts. Your data lives in an **anonymous workspace** tied to your browser by a cookie.

1. Open https://www.solace.fast/app/sdk (the **SDK** tab of the workspace). It is marked
   *Experimental · Public beta*.
2. Tick the box to accept the terms and the privacy policy, and click **Create a workspace and enable
   SDK ingestion** (or **Enable SDK ingestion** if this browser already has a workspace).
3. The page now shows **Ingestion keys**. Enter a name (for example `trip-planner`) and click
   **Create key**.
4. Copy the key now. It starts with `solace_ik_` and is **shown only once**. A workspace can have at
   most 3 active keys.

The key is the only authentication the SDK needs. It can only **add** events to its own workspace;
it cannot read anything. Treat it like a password. You can rotate or revoke it on the same page.

### Keep your workspace

- **Clearing your browser's cookies loses access** to the workspace, its keys and its runs, unless
  you prepared a way back in. In **Settings**, create a **recovery code** and store it somewhere safe,
  for example a password manager. It is shown once and works once. To get back in, open **Attach this
  browser** (`/app/recover`) and enter the code. **Settings** can also make a one-time transfer link,
  to open the workspace in another browser.
- **A workspace is deleted 30 days after its browsers last opened it**, together with its keys and
  runs. Sending events does **not** keep it alive. Open Solace at least once a month.

## 5. Configure

Set the key and the deployment URL. The **Quickstart** box on the SDK page shows the exact URL.

macOS and Linux:

```bash
export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=https://www.solace.fast
```

Windows PowerShell:

```powershell
$env:SOLACE_INGEST_KEY = "solace_ik_..."
$env:SOLACE_ENDPOINT = "https://www.solace.fast"
```

These last for the current terminal window. On macOS and Linux you can keep them in a `.env` file
instead: copy `.env.example` to `.env`, fill it in, and load it with `set -a; . ./.env; set +a`.
Never commit `.env`. You can also pass both values in code, with `solace.init(api_key=..., endpoint=...)`,
but environment variables keep the key out of your source.

## 6. How the agent is instrumented

Open `agent.py`. These are the integration points, in order.

**Configure once, at start-up.**

```python
import solace_sdk as solace

solace.init(
    agent="trip-planner",
    capture={"inputs", "outputs", "errors"},   # opt in; the default sends structure only
)
```

`init` reads `SOLACE_INGEST_KEY` and `SOLACE_ENDPOINT`. The capture categories are `inputs`,
`outputs`, `errors` and `messages`.

**Record tool calls with a decorator.** Each call made inside a run is recorded with its timing,
status, arguments (the input) and return value (the output). An exception marks the call failed and
is re-raised unchanged. Called outside a run, the function runs unrecorded.

```python
@solace.tool(kind="http")
def get_weather(city: str) -> dict:
    ...
```

`kind` is one of `function` (the default), `shell`, `http`, `file`, `llm` or `other`.

**Record a run.** Everything inside the block belongs to one run. The run ends `succeeded`, or
`failed` if an exception escapes the block.

```python
with solace.run("plan a weekend in Lisbon", model="example-model", tags={"env": "tutorial"}) as run:
    plan_trip(run, "Lisbon", happy)
```

**Retries are recognised, not declared.** There is no retry API. After a call fails, Solace links the
next calls to the same **operation** in the same run ("Retry of #0"), until one succeeds. The
operation is:

- the tool name plus its `target`, when the call has one. A retry that changes the input but calls
  the same target is still linked;
- otherwise, the tool name plus its input (for a decorated function, its arguments).

The agent's weather retry calls `get_weather("Lisbon")` again with the same argument, so the two
calls are linked:

```python
for attempt in range(3):
    try:
        weather = get_weather(city)
        break
    except ConnectionError:
        time.sleep(0.5 * (attempt + 1))
```

A retry with **different arguments and no target** is a separate operation and is **not** linked.
If your retries change their arguments, record the call with `run.tool(..., target=...)`, for
example with the URL as the target.

**Record anything else with an explicit call**, for example a model call, and set its output.

```python
with run.tool("draft_itinerary", kind="llm", input=prompt) as call:
    call.set_output(call_llm(prompt))
```

**Record business errors.** This is a call that returns normally but failed for your logic:

```python
with run.tool("book_hotel", kind="http", target="POST https://booking.example/v1/bookings",
              input={"hotel": choice["name"]}) as call:
    response = book_hotel(choice["name"], happy)
    call.set_output(response)
    if response["status"] != "confirmed":
        call.fail(error_type="BookingDeclined", error_code=response["code"], message=response["detail"])
        raise BookingFailed(response["detail"])
```

A tool call also has `call.set_exit_code(code)` for shell commands, `call.set_timed_out()` and
`call.reject()`. `run.error(...)` records an error outside any tool. `run.message(role, text)` records a
chat message, which is sent only if `"messages"` is captured.

**Wait for delivery before exiting.** Events are sent in the background, in batches, at most every
10 seconds in the beta (the server sets this minimum). `flush` sends what is left at once and tells
you what happened. The SDK also flushes when the process exits.

```python
result = solace.flush(timeout=15)    # {"delivered": 12, "pending": 0, "dropped": 0}
stats = solace.stats()               # counts, last_error, ...
```

## 7. Run the agent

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

The booking is declined on purpose, so the run fails and there is something to investigate. All 12
events reached Solace. `delivery_retries` counts the SDK resending a batch of events. It is not your
agent's retries.

Then run the happy path, where every step succeeds:

```bash
python agent.py --happy
```

It prints `Trip booked.` and the same delivery report. The script exits with code 0 when every event
reached Solace, and 1 otherwise, after printing the reason.

## 8. Investigate in Solace

1. Open the **SDK** tab. Under **Runs**, both runs appear as *plan a weekend in Lisbon*: one *Ended
   (failed)* and one *Ended (succeeded)*, each with 12 events and delivery *complete*.
2. Click **Open** on the failed run. Its investigation opens, marked *Python SDK (experimental)*.

What the investigation of the failed run shows:

- **Summary.** "The run ended with an error (BookingFailed). Probable cause: POST
  https://booking.example/v1/bookings failed (tool error) and was not resolved. Recovered: the
  get_weather call after 1 failed attempt. 5 tool calls, 2 failed."
- **Probable root cause**, at *medium confidence* and labelled *inferred*. Solace explains why: the
  link between the failed booking and the error is inferred from their order, because the agent does
  not record why it stopped. The evidence links jump to step #4, step #5 and finding f2.
- **Counters.** Events 12 · Tool calls 5 · Failures 2 · Retries 1 · Duration (about 2 s).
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

  Inputs of decorated functions appear as Python values, for example
  `{'args': ('Lisbon',), 'kwargs': {}}`: the positional and keyword arguments of the call. Every claim
  in the summary and the findings cites the steps and event IDs it is based on.
- **Limitations.** This section states what the investigation cannot see. For example, it is built
  only from instrumented code, messages were not captured, and redaction is not a guarantee.

## 9. Use it with your own agent

Replace `get_weather`, `search_hotels`, `call_llm` and `book_hotel` with your real code. The Solace
calls stay the same.

- **Short scripts and jobs:** keep the `solace.flush(...)` call at the end, or pass
  `flush_timeout=10` to `solace.run(...)` to wait for delivery when each run ends.
- **Long-running agents:** you need nothing more. Batches go out in the background, and the SDK flushes
  when the process exits.
- **Sensitive data:** capture only the categories you need. Capture is off by default.

## 10. Data, retention and limits

These are the beta's provisional values. They may change.

| What | Limit |
| --- | --- |
| Raw events | Deleted 7 days after they are received. |
| Investigation reports | Deleted 30 days after they are first built. |
| Workspace | Deleted, with its keys and runs, 30 days after its browsers last opened it. |
| Active keys | 3 per workspace. |
| Requests | 30 per minute per key; 500 per workspace per day. |
| Stored events | 5,000 events and 5 MB per workspace. |
| One request | At most 200 events and 512,000 bytes; one event at most 32,768 bytes. |
| One run | At most 2,000 events. |
| Sending | At most one batch every 10 seconds, unless a batch is full or you call `flush`. |
| Event timestamps | Within the last 7 days, and at most 24 hours ahead of the server's clock. |
| Service-wide | The beta also has a monthly request budget and a total storage ceiling shared by all workspaces. When either is reached, ingestion pauses (`503 INGEST_PAUSED`). |

When a limit is reached, the SDK counts the events it could not deliver, logs the reason and reports
it in `flush()` and `stats()`. It never raises in your code. All limits and responses are listed in
the [SDK README](../../sdk/python/README.md#limits-provisional).

## Troubleshooting

| What you see | Cause and fix |
| --- | --- |
| `solace: no ingestion key (set SOLACE_INGEST_KEY or pass api_key). The SDK is disabled; nothing will be sent.` | `SOLACE_INGEST_KEY` is not set in this terminal. Your agent still runs normally; the example exits 1. Set it ([step 5](#5-configure)) in the same window you run the agent from. |
| `solace: 401 UNAUTHENTICATED: The ingestion key was refused: it is missing, mistyped or revoked, or its workspace no longer exists.` and `"dropped": 12` | The key is wrong or revoked, or its workspace was deleted. Create a new key on the SDK page. Sending stops for the rest of the process. |
| `disabled: 404 INGEST_DISABLED SDK ingestion is not enabled on the Solace deployment at …` | `SOLACE_ENDPOINT` points to a deployment where SDK ingestion is turned off. Use `https://www.solace.fast`, the URL shown in the SDK page's Quickstart. |
| `solace: 403 INGEST_NOT_ENABLED: The key is valid, but its workspace is not in the invite-only SDK beta yet.` | The workspace has not enabled SDK ingestion (SDK 0.1.0rc2 still describes this as the invite-only beta). Open the SDK page in the workspace's browser and click **Enable SDK ingestion**. |
| `429 QUOTA_EXCEEDED` or `503 INGEST_PAUSED` in `last_error` | The workspace's daily quota or the beta's shared capacity is used up. Events sent meanwhile are dropped as `quota`. Wait and try again later. |
| `"pending"` above 0 after `flush` | The endpoint is slow or unreachable. Check the URL and your network, or raise the flush timeout. |
| The run appears with no inputs or outputs | Capture is off by default. Pass `capture={"inputs", "outputs", "errors"}` to `init`. |
| A retry is not linked to the failed call | The retry used different arguments and the call has no `target`. See [step 6](#6-how-the-agent-is-instrumented). |
| `pip` fails with `Cannot find command 'git'` or similar | Git is not installed or not on your `PATH`. Install it, open a new terminal and try again. |
| `pip` fails with `pathspec 'sdk-v0.1.0rc2' did not match any file(s) known to git` | Check the command for typos: the tag is `sdk-v0.1.0rc2`. |
| `python3: command not found` (Windows) | Use `python` or `py` on Windows. |
| PowerShell: "running scripts is disabled on this system" | Run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that window, then activate again. |
| You lost access to the workspace after clearing cookies | Use your recovery code in **Attach this browser** (`/app/recover`). Without one, the workspace cannot be recovered: start a new one and ask for it to be admitted. |

For every option, limit and response, see the [SDK README](../../sdk/python/README.md).
