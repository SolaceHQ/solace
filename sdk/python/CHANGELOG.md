# Changelog

Unpublished. Versions follow [PEP 440](https://peps.python.org/pep-0440/).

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
