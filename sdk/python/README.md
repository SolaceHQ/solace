# Solace SDK for Python

**Experimental · invite-only beta.** Not published to PyPI. The package is marked
`Private :: Do Not Upload`, so PyPI refuses an accidental upload.

The SDK sends your agent's runs to Solace: tool calls, statuses, timings, retries and failures. Solace
reconstructs each run into an investigation with evidence-backed findings, the same way it does for
OpenHands conversations.

- No runtime dependencies (standard library only). Python 3.9+.
- **Content capture is off by default.** Only structure is sent unless you opt in.
- **Redaction is on by default** for anything you do capture. The server enforces your capture
  settings and redacts again, so content you did not declare is never stored.
- **Delivery is bounded and never blocks or raises in your code.** Every event that could not be
  delivered is counted, logged and reported.

The wire format is [`solace.ingest.v1`](../../docs/ingestion.md).

## Install

```bash
pip install ./sdk/python          # from a checkout of the Solace repository
```

## Get a key

In the Solace workspace, open **SDK**, create a key and copy it (it is shown once). The SDK beta must
be enabled for your workspace.

A key can only **add** events to that workspace. It cannot read anything. Revoke or rotate it on the
same page.

```bash
export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=https://<your Solace deployment>
```

## Use

```python
import subprocess
import solace_sdk as solace

solace.init()

with solace.run("fix failing tests", agent="builder", model="my-model") as run:
    with run.tool("pytest", kind="shell", target="pytest -q") as call:
        result = subprocess.run(["pytest", "-q"])
        call.set_exit_code(result.returncode)     # non-zero marks the call failed

    with run.tool("write_file", kind="file", target="config.yaml"):
        write_config()                            # an exception marks the call failed and is re-raised

solace.shutdown()                                 # also runs at exit
```

- **A run** ends `succeeded` when its block completes, `failed` when an exception escapes it, and
  `cancelled` on `KeyboardInterrupt` or `asyncio.CancelledError`. You can also call
  `run.start()` / `run.end(status, error=...)`. Only the first end counts.
- **A tool call** (`run.tool(name, kind=..., target=..., input=...)`):
  - `kind` is one of `function`, `shell`, `http`, `file`, `llm`, `other`. Use `shell` for commands, so
    Solace reads exit codes and recognises test commands.
  - Inside the block, set results with `call.set_exit_code(n)`, `call.set_timed_out()`,
    `call.set_output(x)`, `call.reject("user" | "policy", reason)` or `call.fail(exc)`.
- **Decorator:** `@solace.tool(kind="http")` records each call of a function as a tool call of the
  current run. Outside a run, the function runs unrecorded.
- **Other events:** `run.message(role, text)` (sent only when messages are captured) and
  `run.error(exc, fatal=False)` for errors that are not one call's result.

## What is sent

By default, only structure:

- run, tool and agent names;
- kinds, timestamps, statuses, exit codes, timeouts;
- error **types** and **codes** (for example `PermissionError` / `EACCES`);
- a **fingerprint** per call.

The fingerprint is an HMAC of the call's target and input under a random key that exists only for
that run and is never sent. It lets Solace recognise retries of the same operation without seeing
the operation.

Not sent by default: inputs, call targets, outputs, messages and error messages.

Opt in explicitly:

```python
solace.init(capture={"errors"})                   # error messages only
solace.init(capture_content=True)                 # inputs, outputs, errors and messages
with run.tool("lookup", input=query, capture_content=False): ...   # per call, capture can only be turned off
```

Without captured content, Solace classifies failures from statuses, exit codes and error types. A
generic error type (say `ValueError`) stays a generic "tool error". The report says what was not
captured.

### Redaction

Captured text (and names) pass through redaction before leaving the process. It covers:

- `Bearer` / `Basic` credentials and passwords in URLs;
- JWTs and PEM private keys;
- AWS, GitHub, GitLab, Slack, Stripe, Google, OpenAI-style and Anthropic-style keys, and Solace keys;
- `password=` / `"token": "…"` style pairs.

Add your own redactors, which run after the built-in ones:

```python
solace.init(capture_content=True, redactors=[lambda s: s.replace(CUSTOMER_ID, "[CUSTOMER]")])
```

Redaction is pattern-based and can miss secrets; keep capture off unless you need it.
`redact=False` turns the built-in patterns off and logs a warning when capture is on.

Captured text is shortened to `max_content_chars` (default 4,000). A marker says how many characters
were removed.

## Delivery

- Events go into a bounded queue (`max_queue=10_000`). A background thread sends batches every
  `flush_interval` seconds (default 10; never more often than the server asks) or as soon as 200 events
  are waiting.
- Network errors, 5xx and rate limiting are retried with exponential backoff (honouring `Retry-After`)
  up to `max_retries` (default 3) times. Re-sending is safe: the server deduplicates by event id.
- A refused key (401/403) or a deployment without ingestion stops sending for the process and logs an
  **error**. A daily quota or a paused service suspends sending until the server's `Retry-After`.

Nothing is dropped silently:

```python
solace.stats()
# {'enabled': True, 'queued': 120, 'pending': 0, 'sent': 118, 'retries': 1,
#  'dropped': {'queue_full': 0, 'retries_exhausted': 0, 'rejected': 2, 'oversize': 0,
#              'auth': 0, 'quota': 0, 'shutdown': 0},
#  'dropped_total': 2, 'last_error': 'rejected: 200 INVALID_EVENT ...', ...}

solace.flush()          # {'delivered': 118, 'pending': 0, 'dropped': 2} since the last flush
```

- Warnings go to the `solace` logger: the first time each kind of loss happens, then at most one
  summary a minute. `shutdown()` logs a final summary if anything was lost.
- Callbacks: `on_error(DeliveryError)` for failed requests and `on_drop(reason, events)` for lost events.
  Exceptions in callbacks are logged, never raised into your code.
- `strict=True` makes `flush()` raise `SolaceDeliveryError` when anything was dropped or is still
  pending. This is useful in tests and CI.
- Each run's end event carries how many of its events were dropped. Solace also detects missing
  sequence numbers on its side, so a crash or a lost end is visible in the report.

If the queue fills, new events are dropped (`queue_full`), except a run's end event. That evicts the
oldest other event, so completions still arrive.

## Options

| Option | Default | |
|---|---|---|
| `api_key` | `$SOLACE_INGEST_KEY` | Without a key the SDK is disabled (one warning) and records nothing. |
| `endpoint` | `$SOLACE_ENDPOINT` or `https://www.solace.fast` | Base URL of your Solace deployment. |
| `capture_content` / `capture` | off | See above. |
| `redact` / `redactors` | on / none | |
| `max_content_chars` | 4000 | Up to 8000. |
| `flush_interval`, `max_batch`, `max_queue` | 10 s, 200, 10,000 | |
| `timeout`, `max_retries` | 10 s, 3 | Per request. |
| `strict` | False | |
| `on_error`, `on_drop` | None | |
| `agent` | None | Default agent name for runs. |
| `enabled` | True | False makes every call a no-op. |

## Limits (provisional)

The beta's limits are provisional and may change. See [docs/ingestion.md](../../docs/ingestion.md).

- 200 events and 512 KB per request;
- 2,000 events per run;
- 30 requests per minute per key;
- 5,000 events and 5 MB stored per workspace;
- 1,000 requests per workspace per day;
- raw events kept 7 days; investigation reports kept 30 days.

## Your workspace

Solace workspaces are anonymous and live in the browsers attached to them:

- Agents sending events do **not** keep a workspace alive. It is deleted 30 days after one of its
  browsers last opened it, together with its keys and runs.
- To open it in another browser, or keep a way back in if cookies are cleared, create a transfer link
  or a recovery code in **Settings › Browsers and recovery**. Whoever holds a valid link or code gets
  the workspace.

## Develop

```bash
cd sdk/python
python -m venv .venv && . .venv/bin/activate
pip install -e '.[test]'
pytest
```

The tests send to a local fake server that validates every request against the committed JSON Schema
(`docs/ingest/solace.ingest.v1.schema.json`, generated from the server's contract). The repository's
Playwright suite also runs `examples/demo_agent.py` against a real local Solace build.
