# Recommendation: licence, privacy policy and terms of service

**Status (2026-12-05): the licence is decided (section 1). A privacy policy and terms of use written
from this inventory are published at https://www.solace.fast/privacy and https://www.solace.fast/terms
(version 2026-12-05, `src/app/(site)/privacy` and `terms`), linked from the footer, the SDK sign-up and
the docs. They have not been reviewed by a lawyer, and no operator legal entity, governing law or
privacy contact address is named, because none has been decided. Those remain open.**

## 1. Licence

**Decided (2026-12-05):** the owner chose **Apache-2.0 for the Python SDK only** (`sdk/python/`).
Implemented: `sdk/python/LICENSE` (the official text), `license = "Apache-2.0"` and
`license-files` in `pyproject.toml`, and a licence note in the SDK README, the example's README, the
tutorial and the repository README, which states that the licence covers `sdk/python/` only. The rest
of the repository is not licensed by this decision. Still open: whether to add a `NOTICE` file with a
copyright line (it needs the copyright holder's exact name), and the contribution policy below.

**Before the decision:** the repository has **no licence file**, and `sdk/python/pyproject.toml` declares no
licence. Public code without a licence is "all rights reserved": developers may read it on GitHub,
but they have no right to install, copy, modify or redistribute it. An SDK announcement invites
exactly that, so a licence decision is a hard prerequisite.

**Points to decide:**

- **The SDK and the app can be licensed differently.** The repository holds the web app as well as
  the SDK. A licence file in `sdk/python/` (plus a `license` field in `pyproject.toml`) can cover the
  SDK only, leaving the app under a separate decision.
- **Common choices for an SDK:**
  - **Apache-2.0** includes an explicit patent grant and is common for company SDKs.
  - **MIT** is the shortest and most permissive.
  - A proprietary or source-available licence is possible, but it discourages adoption of a client
    library.
- **Dependencies:** the SDK uses only the Python standard library, so no third-party licence terms
  flow into it. The app's npm dependencies would need a check if the app is licensed too.
- **Contributions:** if outside contributions will be accepted, decide whether a contributor
  agreement or DCO sign-off is needed.

What implementation needs once you decide: add the licence file or files, the `license` and
`license-files` fields in `pyproject.toml`, and a licence line in both READMEs. Do this before the
release tag.

## 2. Privacy policy

The site has no privacy policy or terms page today (`src/app` has none). The SDK beta collects data
from outside developers' systems, so a policy is needed before the announcement. Based on the code, it
must cover:

| Topic | What the code does |
| --- | --- |
| Identity | No accounts. An anonymous workspace is tied to the browser by a cookie (`solace_workspace`). Attached browsers are stored with a label derived from the browser's user agent and last-seen times. |
| SDK data | Always: run and tool names, kinds, timings, statuses, exit codes, error types, the agent and model names the developer sets, tags, SDK version, and a per-run fingerprint (an HMAC whose key never leaves the agent's process). Only if the developer opts in: inputs, outputs, error messages and chat messages, redacted by the SDK and again by the server. Redaction is pattern-based and not a guarantee. |
| OpenHands data | OpenHands API keys, encrypted at rest; conversation data used for investigations. |
| IP addresses | Used in memory, per server instance, for rate limiting. Not stored in the database by the application. The hosting provider's own logs are separate. |
| Retention | Raw SDK events 7 days; SDK reports 30 days; workspaces deleted 30 days after their browsers last visited; usage counters 90 days; transfer links when used or expired. |
| Deletion | **Settings → Delete this workspace** deletes everything in it at once. Revoking a key stops ingestion. |
| Processors | Vercel (hosting) and Neon (database). Confirm the regions; they decide whether data leaves the EU or US. No analytics or error-tracking service is in the application code. |
| Legal basis and rights | For GDPR/UK GDPR: the basis for processing, access and deletion rights (deletion is self-serve), and a contact for requests. For CCPA: no sale or sharing of personal information. |
| Developer responsibility | Developers decide what their agents send. They must not capture personal data or secrets they are not entitled to share. |
| Contact and changes | An address for privacy requests, and how changes are announced. |

## 3. Terms of service (beta)

Recommended contents:

- **Beta status.** Experimental, provided "as is", with no SLA. Features, limits and data may change
  or be removed.
- **Acceptable use.** No abuse of the ingestion API, no attempts to bypass limits or access other
  workspaces, no illegal content, no personal data without a lawful basis.
- **Limits and suspension.** The provisional limits, and the right to revoke admission or keys.
- **Your data.** Developers keep ownership of what they send. Solace processes it only to provide the
  service. Retention as in the privacy policy.
- **Key security.** Developers are responsible for keeping keys secret and for revoking leaked ones.
- **Liability, warranty disclaimer, governing law, and changes to the terms.**

## 4. Where they must appear

- Footer links on every page, beside the existing site links.
- On the SDK page, next to **Start a workspace** and **Create key**: "By creating a key you agree to
  the Terms and the Privacy Policy."
- In the tutorial's "Before you start" section, and in the SDK README.

Adding these pages and links is a small code change. It is waiting on the owner and a lawyer approving
the texts, not on engineering.
