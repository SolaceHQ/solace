# Changelog

Unpublished. Versions follow [PEP 440](https://peps.python.org/pep-0440/).

## 0.1.0rc2

Not tagged yet: the proposed tag is `sdk-v0.1.0rc2`. `0.1.0rc1` is the SDK of commit `9997e1f`, which
was shared as an install reference; this version supersedes it.

**Tested on Linux only.** The SDK's tests run on Python 3.9 to 3.14 on Linux, and the tutorial was run
on Linux (bash). The Windows PowerShell and macOS instructions have not been run on those platforms.

Hardening for the first controlled production beta.

- **Licensed under Apache-2.0** (`sdk/python/LICENSE`; `License-Expression: Apache-2.0` in the package
  metadata, licence text in the sdist and wheel). The licence covers the SDK directory only.

- **Fork safety.** A process forked with `os.fork()` (or `multiprocessing`'s `fork` start method, or a
  pre-forking server) now gets fresh locks, an empty queue, fresh statistics and a new `process_id`, and
  starts its own sender thread when it first records something. Previously a child inherited the
  parent's queue and locks: it could deadlock on a lock a parent thread held at the time of the fork,
  and it never sent its own events. Runs started before the fork stay the parent's: the child does not
  record their events or end them (one warning).
- **Behaviour change: an opener installed with `urllib.request.install_opener()` no longer applies to the
  SDK** (0.1.0rc1 sent through `urlopen()`, so it used one). The SDK now uses its own connections so a
  fork can wait for or stop a request in progress. Proxies, proxy credentials and extra CA certificates
  are configured with `HTTPS_PROXY` / `NO_PROXY` / `SSL_CERT_FILE` / `SSL_CERT_DIR` (README, **Network
  settings**); a custom `SSLContext`, client certificates and custom handlers are not supported. A global
  opener can no longer turn off certificate verification for the SDK or print its key.
- **Retries:** `408` and `425` are retried; backoff is capped exponential with full jitter (at most 30 s
  per wait; `Retry-After` honoured up to 60 s); `max_retries` defaults to 5 (was 3).
- **Shutdown no longer waits out a retry.** `close()`/`shutdown()` cut a retry wait short, and count a
  batch still waiting or on the wire as `shutdown` instead of leaving it silently pending.
- **Run ends are sent promptly**, and `run(..., flush_timeout=)` / `run.end(flush_timeout=)` can wait for
  delivery (for short-lived processes).
- Tested on Python 3.9 to 3.14 (`scripts/test-sdk-matrix.sh`); the standard-library-only check now also
  runs on 3.9.

## 0.1.0rc1

Release candidate of the first developer beta.

- **Disabled ingestion is no longer reported as an authentication failure.** `404 INGEST_DISABLED`
  (ingestion off on the deployment) and `403 INGEST_NOT_ENABLED` (workspace not in the beta) now drop
  events under a new reason, `disabled`, with a message that says what to check (`SOLACE_ENDPOINT`, or
  asking for the workspace to be enabled) instead of blaming `SOLACE_INGEST_KEY`. `401` stays `auth`.
  `stats()` adds `disabled_reason` and `disabled_message`; `DeliveryError.kind` can be `disabled`.
- **`@solace.tool` supports `async def` functions.** They are awaited inside the call, so duration,
  output and exceptions are recorded correctly. Previously the call was recorded as an instant success.
- **Never raises into agent code on bad content.** A value whose `repr()` raises is sent as a
  placeholder (and gets no fingerprint); if a custom redactor raises, the text is withheld and a warning
  is logged once.
- **Thread safety:** a run ends exactly once even when several threads end it; per-run drop counts are
  updated under the run's lock.
- Package version is single-sourced from `solace_sdk/_version.py`; metadata adds Python version and
  typing classifiers.
- New example: `examples/custom_agent.py` (plain-Python agent, sync and async tools, opt-in capture).

## 0.1.0

Initial internal beta (not released).
