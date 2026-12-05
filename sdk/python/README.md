# Solace SDK for Python

**Version 0.1.0rc2 · experimental · public beta.** Not published to PyPI yet. The package carries
the `Private :: Do Not Upload` classifier, so PyPI refuses an accidental upload. To get an ingestion key,
open https://www.solace.fast/app/sdk, accept the [terms](https://www.solace.fast/terms) and
[privacy policy](https://www.solace.fast/privacy), and enable SDK ingestion for your workspace. Licensed under
[Apache-2.0](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/sdk/python/LICENSE) (this SDK only; see [Licence](#licence)).

The SDK records what your agent does (runs, tool calls, statuses, timings, retries, failures) and
sends it to Solace. Solace reconstructs each run into an investigation with evidence-backed findings,
with the same analysis it applies to OpenHands conversations.

- **Works with any Python agent.** You instrument your own code: there is no dependency on OpenHands
  or any agent framework, and no dedicated framework integration (see [Not supported](#not-supported-yet)).
- **No runtime dependencies** (standard library only). Python 3.9+.
- **Content capture is off by default.** Only structure is sent unless you opt in.
- **What you do capture is redacted twice:** by the SDK before it leaves your process, and again by
  the Solace server before storing. Both passes are pattern-based and are not a guarantee
  ([Privacy and redaction](#privacy-and-redaction)).
- **The SDK never blocks or raises into your code** because of delivery, and nothing is lost silently:
  every event that is not delivered is counted by reason, logged and reported.

Contents: [Install](#install) · [Keys](#authentication-ingestion-keys) · [Quick start](#quick-start) ·
[Instrumenting an agent](#instrumenting-an-agent) · [API reference](#api-reference) ·
[What is sent](#what-is-sent) · [Privacy and redaction](#privacy-and-redaction) ·
[Delivery, errors and retries](#delivery-errors-and-retries) · [Options](#options) ·
[Limits](#limits-provisional) · [Capabilities and limitations](#capabilities-and-limitations) ·
[Develop](#develop) · [Licence](#licence)

## Install

The package is not on PyPI. Install it from the Solace repository, pinned to the release tag. You
need **Python 3.9+** and **Git** on your `PATH` (pip uses Git to fetch the tag). The command is the
same in a Unix shell and in Windows PowerShell:

```bash
pip install "solace-sdk @ git+https://github.com/SolaceHQ/solace.git@sdk-v0.1.0rc2#subdirectory=sdk/python"
```

Check it: `python -c "import solace_sdk; print(solace_sdk.__version__)"` prints `0.1.0rc2`.

Contributors working in a checkout of the repository can install the same code with
`pip install ./sdk/python` (see [Develop](#develop)), or build a wheel with
`pip wheel --no-deps -w dist ./sdk/python`.

A complete, runnable walkthrough (including Windows) is the
[Python SDK tutorial](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/docs/tutorials/python-sdk.md).

## Authentication: ingestion keys

1. Open https://www.solace.fast/app/sdk. Accept the terms and privacy policy and click **Enable SDK
   ingestion** (this also creates the workspace if your browser has none). No account is needed.
2. Create a key. The full key (`solace_ik_` followed by 43 characters) is shown **once**. Solace stores
   only its SHA-256 hash and a short prefix.
3. Give it to your agent through the environment:

```bash
export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=https://www.solace.fast
```

In Windows PowerShell:

```powershell
$env:SOLACE_INGEST_KEY = "solace_ik_..."
$env:SOLACE_ENDPOINT = "https://www.solace.fast"
```

What a key can do:

- It can only **add** events to its own workspace. It cannot read anything (`GET` is refused), and it
  carries no workspace data in responses.
- **Rotate** it on the SDK page: a new key with the same name is shown once above the key list, and the
  old key stops working in the same step. Update `SOLACE_INGEST_KEY` wherever the agent runs.
- **Revoke** it on the same page. Requests with a revoked key are refused (`401`).
- A key stops working when its workspace is deleted (30 days after one of the workspace's browsers last
  opened it; sending events does not keep a workspace alive).
- At most 3 active keys per workspace.

Treat a key like a password. The SDK redacts `solace_ik_…` strings from anything it captures.

## Quick start

```python
import subprocess
import solace_sdk as solace

solace.init()                      # reads SOLACE_INGEST_KEY and SOLACE_ENDPOINT; capture off

with solace.run("fix failing tests", agent="builder", model="my-model") as run:
    with run.tool("pytest", kind="shell", target="pytest -q") as call:
        result = subprocess.run(["pytest", "-q"])
        call.set_exit_code(result.returncode)     # non-zero marks the call failed

    with run.tool("write_file", kind="file", target="config.yaml"):
        write_config()                            # an exception marks the call failed and is re-raised

print(solace.flush())              # {'delivered': 6, 'pending': 0, 'dropped': 0}
solace.shutdown()                  # also runs automatically at exit
```

Open **SDK** in Solace: the run appears in the runs table and, once it ends, as an investigation.

Three runnable examples (all tools simulated, deterministic):

- [`examples/trip_planner/`](https://github.com/SolaceHQ/solace/tree/sdk-v0.1.0rc2/sdk/python/examples/trip_planner): the agent used in the [tutorial](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/docs/tutorials/python-sdk.md), installable on its own (a retry, an LLM step, a business error, delivery checks).
- [`examples/demo_agent.py`](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/sdk/python/examples/demo_agent.py): the smallest instrumented agent.
- [`examples/custom_agent.py`](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/sdk/python/examples/custom_agent.py): a plain-Python agent with sync and `async`
  decorated tools, a retried HTTP call, an LLM step, a message, a non-fatal error and opt-in capture
  (`SOLACE_CAPTURE=inputs,outputs,errors,messages`).

## Instrumenting an agent

**Runs.** A run is one execution of your agent, from start to outcome.

```python
with solace.run("nightly triage", agent="triage-bot", model="my-model",
                tags={"env": "staging", "repo": "billing-api"}, run_id=None) as run:
    ...
```

- It ends `succeeded` when the block completes, `failed` when an exception escapes it, and `cancelled`
  on `KeyboardInterrupt` or `asyncio.CancelledError`. The exception is always re-raised.
- Without a `with` block: `run = solace.run(...).start()` and later `run.end("failed", error=exc)`.
  Only the first end counts, also when several threads end the same run.
- `agent` is the name Solace shows for the run ("triage-bot (Python SDK)"). Set a default for every run
  with `solace.init(agent="triage-bot")`.
- `run_id` defaults to a random id. Pass your own (up to 128 characters: letters, digits, `_ . : -`)
  to correlate with your logs. Run ids are scoped to your workspace.
- `tags`: up to 20 string pairs. Keys are lower-cased.

**Tool calls**, as context managers:

```python
with run.tool("search", kind="http", target=url, input=params) as call:
    response = http_get(url, params)
    call.set_output(response.text)
```

- `kind` is one of `function`, `shell`, `http`, `file`, `llm`, `other`. Use `shell` for commands, so
  Solace reads exit codes and recognises test commands.
- Inside the block: `call.set_output(x)`, `call.set_exit_code(n)`, `call.set_timed_out()`,
  `call.reject("user" | "policy", reason=None)`, `call.fail(exc=None, error_type=…, error_code=…,
  message=…)`. An exception escaping the block marks the call failed (with its type and `errno` code)
  and is re-raised.
- A call is `failed` if it raised, was marked failed, exited non-zero or timed out; `rejected` if
  rejected; otherwise `succeeded`.

**Decorator**, for functions your agent calls as tools (sync or `async`):

```python
@solace.tool(kind="http")
async def fetch(url: str) -> str: ...

@solace.tool("read", kind="file")
def read_file(path: str) -> str: ...
```

Each call inside a run is recorded with its arguments as input and its return value as output (both
sent only when captured). `async` functions are awaited inside the call, so timing and exceptions are
right. Outside a run, the function runs unrecorded.

**Retries** need no extra code, and there is no API to declare one: Solace *infers* them. After a
call fails, the next calls to the same **operation** in the same run are linked to it ("Retry of
#3") until one succeeds. The operation is:

- the tool name and its `target`, when the call has a target (so a retry that changes the input but
  calls the same target is still linked, as a *changed* retry);
- otherwise the tool name and its input (a decorated function's arguments). Without captured inputs,
  Solace compares a per-run fingerprint of the name, target and input instead
  ([What is sent](#what-is-sent)).

So a retry with different arguments and no `target` is a separate operation and is **not** linked;
set `target` (for example the URL) when that matters. Calls are linked only after a failure and only
within one run. The SDK's own resending of event batches (`stats()["retries"]`) is unrelated.

**Other events:** `run.message(role, text)` for user/assistant/system/tool messages (sent only when
messages are captured), and `run.error(exc=None, fatal=False, error_type=…, error_code=…,
message=…)` for errors that are not one tool call's result.

**Threads and asyncio.** The current run is a context variable: it follows `asyncio` tasks created
inside the run. Several threads can record calls of the same run; sequence numbers stay unique and
gapless. In a thread you start yourself, pass the run object (or use `run.tool` directly), because
new threads do not inherit context variables.

**Processes.** The SDK is fork-safe (`os.fork()`, `multiprocessing` with the `fork` start method,
pre-forking servers such as gunicorn). A forked child starts over with fresh locks, an empty queue and its
own `process_id`, and starts its own sender thread when it first records something; the parent still
delivers what it had queued, so nothing is sent twice, and a lock some parent thread held at the moment of
the fork is never waited on. Runs started before the fork belong to the parent: the child does not record
events for them and cannot end them (one warning is logged); start a new run in the child. A child that
exits with `os._exit()` skips the exit-time flush: call `solace.flush()` first. Processes started with
`spawn` or `forkserver` import the SDK afresh and need their own `solace.init()`.

A fork never splits an SDK request: a request holds locks inside Python's HTTP stack, OpenSSL and the
resolver, and a child forked in the middle of one could block forever on its own first HTTPS call or
hostname lookup. So `os.fork()` first waits for the request in progress, usually a few milliseconds and at
most 2 seconds. A request still running after 2 seconds is aborted (it is retried at once, without using up
a retry; the server ignores events it already has) and the fork waits up to 1 second more. Python cannot
cancel a fork, so if the request still cannot be stopped (only a hostname lookup that hangs can do this), the
fork goes ahead but the child never sends: its events are counted as dropped (`disabled`), `stats()`
reports `"disabled": "FORK_DURING_REQUEST"` with an explanation, and both processes log a warning. The
parent counts such forks in `stats()["unsafe_forks"]`, and aborted requests in
`stats()["fork_aborted_requests"]`. Forks while no request is in progress are not delayed, and
`subprocess` never waits.

**Short-lived processes.** Ending a run wakes the sender, so a finished run is sent as soon as the
server's minimum interval allows. To wait for delivery (serverless functions, jobs), pass
`flush_timeout`: `solace.run("job", flush_timeout=5)` or `run.end(flush_timeout=5)`, which then returns
the flush result.

## API reference

Module-level functions use one global client, created by `init()` (or lazily from the environment).

| Function | Returns | |
|---|---|---|
| `init(api_key=None, endpoint=None, **options)` | `Client` | Configure the SDK. Calling it again flushes and replaces the previous client. Options: [Options](#options). |
| `run(name, *, agent=None, model=None, tags=None, run_id=None, flush_timeout=None)` | `Run` | Describe a run. Use as a context manager or call `start()`. With `flush_timeout`, ending the run waits up to that many seconds for delivery. |
| `tool(name=None, *, kind="function", capture_content=None)` | decorator | Record each call of a sync or async function as a tool call of the current run. |
| `current_run()` | `Run` or `None` | The run of the current context. |
| `flush(timeout=10.0)` | `dict` | Send what is queued now. `{"delivered", "pending", "dropped"}` since the last flush. |
| `stats()` | `dict` | Cumulative delivery statistics ([below](#observing-delivery)). |
| `shutdown(timeout=5.0)` | `dict` | Flush, stop the sender, log a summary of any loss. Runs at exit. |
| `get_client()` | `Client` | The global client. |
| `redact(text, extra=())` | `str` | The built-in redaction, for your own use or tests. |

Classes: `Client` (the same methods, for using several configurations side by side), `Run`
(`start`, `end`, `tool`, `message`, `error`, `id`), `ToolCall`, `DeliveryError` (`kind`, `status`,
`code`, `message`, passed to `on_error`), `SolaceDeliveryError` (raised by `flush()` with
`strict=True`; `.result` holds the counts). Constants: `CATEGORIES`, `DROP_REASONS`, `REDACTED`,
`__version__`.

Programming errors (an unknown `kind`, a run status other than `succeeded`/`failed`/`cancelled`, an
unknown capture category) raise `ValueError` immediately. Nothing else in the SDK raises into your code.

## What is sent

By default, only structure:

- run, tool and agent names, model, tags;
- kinds, timestamps, statuses, exit codes, timeouts, rejections;
- error **types** and **codes** (for example `PermissionError` / `EACCES`);
- a **fingerprint** per call: an HMAC of the call's target and input under a random key that exists
  only in your process for that run and is never sent. It lets Solace recognise retries without seeing
  the operation.

Not sent by default: inputs, call targets, outputs, messages and error messages. Opt in explicitly:

```python
solace.init(capture={"errors"})                   # error messages only
solace.init(capture_content=True)                 # inputs, outputs, errors and messages
with run.tool("lookup", input=query, capture_content=False): ...   # per call, capture can only be turned off
```

Every batch declares what this process captures, and the server enforces the declaration: content in
a category that was not declared is removed before storage, and a message event is refused unless
messages were declared. So when a report says capture was off, no content is stored.

Without captured content, Solace classifies failures from statuses, exit codes and error types. A
generic error type (say `ValueError`) stays a generic "tool error". The report says what was not
captured.

## Privacy and redaction

When you capture content, it is redacted in two passes:

1. **In the SDK, before sending.** On by default for captured text and for names. It removes common
   secret formats: `Bearer`/`Basic` credentials, passwords in URLs, JWTs, PEM private keys; AWS, GitHub,
   GitLab, Slack, Stripe, Google, OpenAI-style, Anthropic-style and Solace keys; `password=` /
   `"token": "…"` style pairs. Your own redactors run after the built-in ones:

   ```python
   solace.init(capture_content=True, redactors=[lambda s: s.replace(CUSTOMER_ID, "[CUSTOMER]")])
   ```

   If a redactor raises, the affected text is withheld (`[WITHHELD: redactor failed]`) and a warning is
   logged once. `redact=False` turns the built-in patterns off (a warning is logged when capture is on).
2. **On the Solace server, before storing.** The same patterns run again on every captured field and
   every name, whatever the client did. Both implementations are tested against one shared case file
   (`docs/ingest/redaction-cases.json`).

What this does **not** give you:

- **No guarantee.** Both passes match known patterns. A secret in an unusual format, or personal data
  that looks like ordinary text, can pass through both.
- **No verification of the client.** Solace cannot confirm what the SDK removed (or whether it ran),
  only what its own pass removed. Reports say this.

So keep capture off unless you need it, capture only the categories you need, turn it off for
sensitive calls (`capture_content=False`), and add redactors for identifiers specific to you.
Captured text is shortened to `max_content_chars` (default 4,000; up to 8,000), with a marker saying
how much was removed.

## Delivery, errors and retries

- Events go into a bounded queue (`max_queue=10_000`). A background thread sends batches every
  `flush_interval` seconds (default 10, never more often than the server asks) or as soon as
  `max_batch` (200) events are waiting.
- **Ordering:** each run's events carry a sequence number assigned when they happen; Solace orders by
  it, so batches can arrive in any order. A batch that is too large is split in order.
- **Retries:** network errors, `5xx`, `408`, `425` and `429 RATE_LIMITED` are retried with capped
  exponential backoff and full jitter (the n-th retry waits a random time up to
  `min(30 s, 0.5 s × 2^(n-1))`), or after `Retry-After` when the server sends one (at most 60 s), up to
  `max_retries` (default 5). Then the batch is dropped as `retries_exhausted`.
- **Idempotency:** every event has a unique id. Re-sending is safe: Solace acknowledges events it already
  has as duplicates and stores nothing twice.
- `flush()` waits up to its timeout and reports what is still `pending`. `shutdown()` (also at exit)
  flushes for up to 5 seconds; what is still queued then is dropped as `shutdown` and logged. A batch
  waiting for a retry is abandoned at once, and one whose request is still in flight gets half a second
  more; both are then counted as `shutdown` (the process can no longer confirm their delivery).
- **Network settings:** see below.

### Network settings

The SDK sends over HTTPS, always with certificate verification, and reads its network settings from
the environment, where Python's standard library reads them:

| Need | Setting |
| --- | --- |
| HTTPS proxy | `HTTPS_PROXY=http://proxy.example:3128` |
| Proxy that requires a password (Basic) | `HTTPS_PROXY=http://user:password@proxy.example:3128` (URL-encode special characters) |
| Hosts that bypass the proxy | `NO_PROXY=…` |
| Company or private certificate authority | `SSL_CERT_FILE=/path/ca-bundle.pem` or `SSL_CERT_DIR=/path/certs` |

The variables are read when the SDK first sends, so set them before then (in the environment, or with
`os.environ` early in your program).

**`urllib.request.install_opener()` does not apply to the SDK.** The SDK builds its own opener and
connections, because the fork guard (see **Processes**) must be able to stop a request in progress. An
opener installed process-wide, by your code or by a library you use, keeps working for every other
`urllib` request but is not used for Solace. This is deliberate: it also means such an opener cannot turn
off certificate verification for the SDK, route its requests through a proxy you did not choose for it,
or print its key (for example a `debuglevel` handler). What this rules out:

- proxies or proxy credentials configured only in code: use `HTTPS_PROXY` instead;
- a custom `ssl.SSLContext` (extra CA certificates): use `SSL_CERT_FILE` / `SSL_CERT_DIR` instead;
- client certificates (mutual TLS), Digest or NTLM proxy authentication, and custom handlers, headers or
  cookies: not supported. Solace's ingestion endpoint does not need any of them; tell us if your network
  does.

### When Solace refuses

| Response | What it means | What the SDK does | What to do |
|---|---|---|---|
| `401 UNAUTHENTICATED` | The key is missing, mistyped or revoked, or its workspace no longer exists. | Logs an **error**, stops sending for this process. Later events are dropped as `auth`. | Check `SOLACE_INGEST_KEY`, or create a new key. |
| `404 INGEST_DISABLED` | SDK ingestion is not enabled on that deployment. The key was not checked. | Logs an **error**, stops sending. Events are dropped as `disabled`. | Check `SOLACE_ENDPOINT`. If it is right, that deployment does not accept SDK events. |
| `403 INGEST_NOT_ENABLED` | The key is valid, but SDK ingestion is not enabled for its workspace (this version's log message still calls it the invite-only beta). | Logs an **error**, stops sending. Events are dropped as `disabled`. | Open the workspace's SDK page and enable SDK ingestion. |
| `429 QUOTA_EXCEEDED`, `503 INGEST_PAUSED` | The workspace's daily quota, or the service's capacity, is used up. | Pauses until `Retry-After`; events in that time are dropped as `quota`. | Wait, or send less. |
| `429 RATE_LIMITED`, `408`, `425`, `5xx`, network error | Temporary. | Retries with backoff. | Nothing, unless it persists. |
| `413 PAYLOAD_TOO_LARGE` | The batch was too big. | Splits it; a single event that is still too large is dropped as `oversize`. | Capture less content per call. |
| `200` with `rejected` entries | Some events were refused (invalid, run closed, quota, …). | Drops those events as `rejected`, logs the codes. | See the codes in [docs/ingestion.md](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/docs/ingestion.md). |

### Observing delivery

```python
solace.stats()
# {'enabled': True, 'endpoint': 'https://…', 'capture': {...}, 'process_id': '…',
#  'queued': 120, 'pending': 0, 'sent': 118, 'duplicates': 0, 'requests': 3, 'failed_requests': 1,
#  'retries': 1, 'fork_aborted_requests': 0, 'unsafe_forks': 0,
#  'dropped': {'queue_full': 0, 'retries_exhausted': 0, 'rejected': 2, 'oversize': 0,
#              'auth': 0, 'disabled': 0, 'quota': 0, 'shutdown': 0},
#  'dropped_total': 2, 'last_error': 'rejected: 200 INVALID_EVENT …', 'last_error_at': …,
#  'last_success_at': …, 'disabled': None, 'disabled_reason': None, 'disabled_message': None}
```

- `disabled` is the refusal code once sending stopped for good (`UNAUTHENTICATED`, `INGEST_DISABLED`,
  `INGEST_NOT_ENABLED`, or `FORK_DURING_REQUEST` in a forked child, see **Processes**); `disabled_reason`
  is `auth` or `disabled`; `disabled_message` says what to do.
- The `solace` logger gets a warning the first time each kind of loss happens, then at most one summary
  a minute. Refusals that stop sending are logged at **error** level.
- Callbacks: `on_error(DeliveryError)` for failed requests, `on_drop(reason, events)` for lost events.
  Exceptions in callbacks are logged, never raised into your code.
- `strict=True` makes `flush()` raise `SolaceDeliveryError` when anything was dropped or is still
  pending. Useful in tests and CI.
- Loss is also visible in Solace: each run's end event carries how many of its events were dropped, each
  batch reports the process's drop counts (shown on the key), and Solace detects missing sequence
  numbers, so a crash or a lost end shows in the report.
- If the queue fills, new events are dropped (`queue_full`), except a run's end event, which evicts the
  oldest other event so completions still arrive.
- Without a key the SDK is disabled: one warning, `stats()["enabled"] is False`, nothing is recorded.

## Options

| Option | Default | |
|---|---|---|
| `api_key` | `$SOLACE_INGEST_KEY` | Without a key the SDK is disabled (one warning) and records nothing. |
| `endpoint` | `$SOLACE_ENDPOINT` or `https://www.solace.fast` | Base URL of your Solace deployment. |
| `capture_content` / `capture` | off | `True`, or a set of `inputs`, `outputs`, `errors`, `messages`. |
| `redact` / `redactors` | on / none | |
| `max_content_chars` | 4000 | 200 to 8000. |
| `flush_interval`, `max_batch`, `max_queue` | 10 s, 200, 10,000 | The server sets a minimum interval (10 s in the beta) that overrides a smaller `flush_interval` after the first response. `flush()`, a run's `flush_timeout`, a full batch and exit send at once. |
| `timeout`, `max_retries` | 10 s, 5 | Per request. |
| `strict` | False | `flush()` raises on loss. |
| `on_error`, `on_drop` | None | Delivery callbacks. |
| `agent` | None | Default agent name for runs. |
| `enabled` | True | False makes every call a no-op. |

## Limits (provisional)

The beta's limits are provisional and may change. Details: [docs/ingestion.md](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/docs/ingestion.md).

- 200 events and 512,000 bytes per request; 32,768 bytes per event;
- 2,000 events per run;
- 30 requests per minute per key;
- 5,000 events and 5 MB stored per workspace; 500 requests per workspace per day; 3 active keys per workspace;
- raw events kept 7 days; SDK investigation reports kept 30 days;
- events must be timestamped within the last 7 days and at most 24 hours ahead of the server's clock.

## Capabilities and limitations

### Supported

- Instrumenting any Python 3.9+ agent by hand: runs, tool calls (context manager or decorator, sync or
  `async`), messages, errors, agent/model/tags, custom run ids.
- Investigations built from SDK runs with the same analysis as OpenHands conversations: outcome,
  findings with evidence and confidence, retries, timeline, limitations.
- Opt-in content capture with two-pass redaction; server-side enforcement of capture declarations.
- Bounded, non-blocking, idempotent delivery with retries and full loss accounting.
- Write-only, rotatable, revocable keys; per-workspace isolation; quotas and retention.

### Not supported (yet)

- **No framework integrations.** There is no LangChain, LlamaIndex, CrewAI, AutoGen, OpenAI Agents SDK
  or other integration; you call the SDK from your own code. The `llm` tool kind is a label, not an
  automatic LLM-call capture.
- **No sessions or conversations above runs.** A run is the unit. Group related runs with tags.
- **No nested spans.** Tool calls inside tool calls are recorded as separate calls of the run, without a
  parent link.
- **No offline buffering.** Events live in memory; if the process is killed, queued events are lost (the
  missing sequence numbers show in the report).
- **No custom TLS or proxy configuration in code** (client certificates, a custom `SSLContext`, an
  installed `urllib` opener). Use the environment variables in **Network settings**.
- **No other languages.** Python only.
- **Not on PyPI yet.** Install from GitHub (see [Install](#install)).

## Develop

```bash
cd sdk/python
python -m venv .venv && . .venv/bin/activate
pip install -e '.[test]'
pytest
```

The tests send to a local fake server that validates every request against the committed JSON Schema
(`docs/ingest/solace.ingest.v1.schema.json`, generated from the server's contract). The repository's
Playwright suite runs both examples against a real local production build of Solace, with ingestion
enabled and with it disabled (`e2e/sdk.spec.ts`, `e2e/flag-off.spec.ts`).

Changes: [CHANGELOG.md](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/sdk/python/CHANGELOG.md).

## Licence

The Solace Python SDK, meaning everything in the repository's `sdk/python/` directory (the package,
its tests and the examples), is licensed under the [Apache License, Version 2.0](https://github.com/SolaceHQ/solace/blob/sdk-v0.1.0rc2/sdk/python/LICENSE). The
package metadata declares it (`License-Expression: Apache-2.0`), and the licence text is included in
the sdist and the wheel.

The licence covers `sdk/python/` only. It does not apply to any other part of the Solace repository,
such as the web application.
