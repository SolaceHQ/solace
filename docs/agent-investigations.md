# Agent investigations: discovery, sources and the case model

Status on 2026-12-06: **built on the branch, not deployed.** Experimental. Validation results: see the end of this document.

A developer gives Solace an agent identifier or an execution record. Solace retrieves the evidence
it can reach, normalises each execution into one model, runs the same diagnostics on all of them,
and connects agents, identities, wallets, executions, tools, transactions and outcomes in one graph.
Every node and edge records where it came from and on what basis.

## Architecture

```
identifier ──identify()──► typed reference ──► sources (connectors) ──► evidence
file ─────importExecutionFile()──► format detection ──► adapter ──► NormalizedRun ─┐
                                                                                   ├─► buildReport() ─► AgentReport (per execution)
on-chain txs / feeds / workspace runs ──► NormalizedRun ───────────────────────────┘
                                   all of it ──► CaseBuilder ──► AgentCase (graph + findings + sources + limitations)
```

| Layer | Code | Reuses |
| --- | --- | --- |
| Identifier classification (pure) | `src/lib/discovery/identify.ts` | — |
| Public agent directory (cited claims) | `src/lib/discovery/directory.ts` | — |
| Canonical case model, provenance | `src/lib/discovery/model.ts` | `AgentReport` |
| Orchestration and cross-source diagnostics | `src/lib/discovery/investigate.ts` | `buildReport`, chain services |
| Sources | `src/lib/discovery/sources/{onchain,erc8004,feed}.ts` | `walletReport`, `reconstructTransaction`, `rpc` |
| File import and format detection (pure) | `src/lib/agents/importFile.ts` | OpenHands adapter |
| Trace adapters (pure) | `src/lib/agents/adapters/{otel,openaiAgents,spans}.ts` | `analysis.ts` |
| Storage (per workspace) | `src/lib/discovery/cases.ts`, table `agent_cases` | workspace isolation |
| Actions (throttled, budgeted) | `src/lib/discovery/actions.ts` | `throttle`, `runWithBudget` |
| Discovery API (no upstream calls) | `GET /api/v1/discover?q=` | `handle` (rate limit) |
| UI | `/app/investigate`, `/app/cases/[id]` | `ReportView`, workspace UI |

The analysis engine (`src/lib/agents/analysis.ts`) is unchanged: every new source is an adapter that
produces a `NormalizedRun`. `ToolStep.actor` (the agent that made a call) and `NormalizedRun.graph`
(agents and handoffs) are optional additions; OpenHands and SDK reports are byte-identical (golden tests).

## Identifiers

| Input | Example | Resolved through |
| --- | --- | --- |
| Wallet or contract address, or an explorer address link | `0xF965…BA4a` | Robinhood Chain (wallet scan, nonce, balance); directory claims |
| Transaction hash, or an explorer tx link | `0x0265…43ac` | Robinhood Chain (full reconstruction) |
| ERC-8004 identity | `erc8004:26287`, `eip155:4663:<registry>:<id>` | Identity Registry (owner, registration file, agent wallet, registration and transfer transactions), then the owner's wallet |
| Directory agent, or its listed profile URL | `nomad:nomad-ai` | Every claim its operator publishes: wallets, identity, feed |
| Anything id-like | `run_…`, a conversation id | This workspace's SDK runs and stored OpenHands investigations |

Other URLs are never fetched (no server-side request to user-supplied addresses). ERC-8004
identities on chains other than Robinhood Chain (4663, testnet 46630) are refused with a reason.

## Provenance

Every node and edge has `provenance: { source, ref, retrievedAt, basis, confidence?, note? }`:

- **verified** (shown as *Observed*): read from an authoritative record (a receipt, the registry, the
  framework's own trace);
- **derived**: computed from verified data (counts, concurrency from overlapping times, consistency
  between claims and the chain);
- **inferred**: an interpretation or a third party's claim, with confidence and a citation (a
  directory link, incident grouping, a probable root cause);
- **unavailable**: Solace looked and the source did not provide it.

Agents are never merged by name. Agents seen in a trace are scoped to that trace; a directory agent is
linked to a wallet or identity only by a cited claim. Example from real data: Nomad says Nomad AI is
ERC-8004 #26287; the registration file names it "Oak agent". The case shows both, links them only
through Nomad's cited claim plus the on-chain ownership check, and says so.

## Sources and their limits

| Source | Status | What it cannot show |
| --- | --- | --- |
| Robinhood Chain (public RPC) | Available | A list of every transaction a wallet sent. The wallet scan finds transactions through token-transfer logs in the most recent ~60,000 blocks; transactions that moved no token (most reverted ones) are invisible to it. No archive state. The nonce is compared with what was observed. |
| Explorer transaction index (Blockscout API) | Built, currently refused | Lists every transaction of a wallet; each one used is re-read from the RPC, so status and sender stay verified. The public API answers Solace's servers (and production) with a bot-protection page (HTTP 403), so today the case records the refusal and falls back to the scan. `SOLACE_EXPLORER_API_URL_<NETWORK>` and `SOLACE_EXPLORER_API_KEY` point it at a keyed endpoint. |
| ERC-8004 registry | Experimental | Remote registration files (https:, ipfs:) are not fetched; inline `data:` files are parsed. Registration and transfer history comes from the registry's events over the whole chain (address-filtered queries of 10M blocks). |
| Public agent directory | Experimental | One entry (Nomad AI), read from Nomad's own documentation on 2026-12-05. Claims are not verified beyond what the chain can check. |
| Public feeds | Experimental | Only feeds in the directory are fetched (timeout, 64 KB cap, no redirects). Nomad AI's feed holds plain lines for the latest run, without timestamps: self-reported, not matched to transactions. |
| OpenTelemetry OTLP/JSON | Experimental | Spans without OpenInference or GenAI kinds are counted, not shown. Model calls are counted; prompts and completions are not kept. Stack traces are dropped. |
| OpenAI Agents SDK export | Experimental | The SDK redacts tool error details by default, so failures show that a tool failed, not why. |
| OpenHands event files | Experimental | Without the conversation record, the final status is unknown. |
| CrewAI (through OpenTelemetry) | Experimental | OpenInference's CrewAI instrumentor (1.1.31, CrewAI 1.15) records tool calls only for agents using function calling; text (ReAct) agents produce agent spans only, and the case says so. No model-call spans. |
| Claude Agent SDK (through OpenTelemetry) | Experimental | OpenInference's instrumentor records tool calls (built-in and MCP) through the SDK's hooks, with errors; no model-call spans. |

Planned (not built): LangSmith and Langfuse APIs, live OTLP ingestion, AutoGen and LlamaIndex traces
verified through OpenTelemetry, other EVM chains, remote ERC-8004 registration files, platform profiles
such as Rushr.

## Safety and limits

- Cases live in the visitor's anonymous workspace (`agent_cases`, deleted with it).
- **Retention (free tier): 48 hours after the investigation completes** (`lib/discovery/caseRetention.ts`,
  the one place that decides it).
  - **Calculation:** `completed_at` is the moment the finished case is handed to storage (the server
    action records it right after the investigation returns: after the identifier investigation's
    result, or after the uploaded file has been investigated). `expires_at = completed_at + 48 hours`,
    computed in the database in the insert (`completed_at = LEAST(given time, now())`, so a future
    time cannot lengthen retention). Each case records `retention` (the tier), `completed_at` and
    `expires_at`, all NOT NULL. The case's own `createdAt` is when the investigation started.
  - **Display:** stored and sent in UTC. The case page and the list show the deletion time in the
    visitor's local time zone, named (for example `GMT+9`), with a countdown; the server's first
    render shows UTC until the browser takes over.
  - **Access:** from `expires_at` on, the case is unreachable: every read (`getCase`, `listCases`, so
    the case page, the list and anything built on them) requires `expires_at > now()`, whether or not
    the row has been deleted yet.
  - **Deletion,** decided from the database, never from in-memory timers, so restarts lose nothing:
    - a **daily Vercel Cron Job** (`vercel.json`, `GET /api/cron/housekeeping` at 04:17 UTC; on Hobby it
      fires at some point within that hour, once a day, best effort, not retried, production only).
      With `CRON_SECRET` set in the project, Vercel sends it and the job drains the whole backlog, run
      after run, for up to 45 s. Without it the job does what any page load does (one throttled run),
      so it works without a new secret; setting one is recommended;
    - retention housekeeping after workspace page loads and ingest requests (at most every 10 minutes
      per instance);
    - each case save, under its lock, deletes up to 500 expired cases.
    Housekeeping deletes in batches of 2,000 until a batch deletes nothing (a short batch is not taken
    as the end, since concurrent deletions can shorten it) or its 5 s budget is spent; anything left
    is picked up by the next run, because what is due is read from `expires_at`. The activity entry
    recording a case (`activity.case_id`, `ON DELETE CASCADE`) is deleted with it.
  - **Bound on physical deletion with no traffic:** the daily job, so normally within about 25 hours
    of expiry (one day plus the hour's spread); a missed run is caught up by the next. The case is
    unreachable from the moment it expires regardless.
  - **Always bounded:** tiers are explicit entries of `RETENTION_TIERS` (`free` 48 h; `extended-3d`
    72 h and `extended-7d` 168 h defined for later, not granted), each a whole number of hours at most
    `MAX_CASE_RETENTION_HOURS` (168). There is no unlimited value, null or environment override. The
    database enforces the same (`agent_cases_retention_bounded`: `completed_at < expires_at <=
    completed_at + 168 hours`).
  - **Future tiers** (credits or a wallet): grant a tier in `caseRetentionFor(workspaceId)` for new
    cases; extend an existing case by setting `retention` and `expires_at = completed_at + the tier's
    hours` (`retentionWindow(tier)`). Reads, limits and deletion follow `expires_at` and need no change.
- Storage limits, checked inside one transaction under an advisory lock before anything is written
  (so parallel requests cannot pass them together; tested on PGlite and on a real Postgres with
  parallel connections, `cases.pg.test.ts`). Only cases that have not expired count, and nothing is
  ever deleted to make room: a case that would pass a limit is refused with a message saying why.
  - **1 MB per case** (`SOLACE_CASE_MAX_BYTES`, default 1,000,000 bytes of stored JSON): a larger case
    is refused with a message naming its size and the limit.
  - **50 cases and 5 MB per workspace** (`SOLACE_CASES_WORKSPACE_BYTES`, default 5,000,000): refused
    with how long until the workspace's earliest case expires, after which a new one fits.
  - **50 MB for the whole service** (`SOLACE_CASES_GLOBAL_BYTES`, default 50,000,000): refused with
    "storage for saved investigations is full"; space frees up as cases expire.
  - Typical cases measured 12.5 to 16 KB; the 4 MB upload limit alone allowed cases of about 18 MB.
- Uploaded files: 4 MB (Vercel refuses function request bodies over 4.5 MB; the browser checks the
  size before sending), 20,000 spans, 10 executions; redacted by pattern (the ingestion patterns)
  before storage; the file is not kept. Server actions accept bodies up to 4.5 MB (`next.config.ts`).
  Attribute values nested deeper than 16 levels are not read; attribute maps have no prototype.
- Outbound requests: feeds only from the directory's allowlist (no redirects, 8 s, 64 KB read as a
  stream and cut off); the explorer API only at its configured host (redirects refused); chain RPC only
  at configured endpoints. No URL a user types is ever fetched.
- ERC-8004: only the official Identity Registry of each network is read (any other contract could
  answer `ownerOf`/`tokenURI` with anything); inline registration files over 256 KB are not parsed.
- Cases are read with both the case id and the caller's workspace id; another browser gets a 404.
- Identifier investigations: 10 per client per 15 minutes; at most 900 upstream RPC calls and 50 s;
  at most 2 wallets scanned and 8 transactions reconstructed per wallet.
- The discovery API makes no upstream call.

## Tests with real data

- `src/lib/agents/__imports__/`: traces produced by running real framework code with a scripted model
  (no LLM key): a LangGraph ReAct agent with the OpenInference instrumentor (OTLP/JSON), and an OpenAI
  Agents SDK run with a handoff, exported both natively and through OpenInference. The scripts are
  next to them. `importFile.test.ts` checks both formats agree on the same run.
- `src/lib/discovery/__fixtures__/live-recording.json`: every source response for six real subjects
  (Nomad AI, ERC-8004 #26287 and a missing id, a claimed wallet, a busy bot wallet, a reverted
  transaction), recorded from Robinhood Chain mainnet and Nomad AI's public feed. `investigate.test.ts`
  replays it. Re-record with:

  ```
  NODE_USE_ENV_PROXY=1 SOLACE_LIVE=1 SOLACE_RECORD=1 npx vitest run src/lib/discovery/investigate.live.test.ts
  ```
- `e2e/investigate.spec.ts`: uploads, isolation between browsers, the ERC-8004 case (chain responses
  in `e2e/cassettes/e2e.json`), refusals, and the discovery API.

## Validation (2026-12-06)

Different ecosystems, one pipeline. Each was run for real with a scripted model (no LLM key), and the
output went through the same import, analysis and case model:

| Ecosystem | Record | Result |
| --- | --- | --- |
| LangGraph (OpenInference) | OTLP/JSON | 4 tool calls, retry, unresolved network failure |
| OpenAI Agents SDK (own tracing, and OpenInference) | native export and OTLP/JSON | same calls in both formats; handoff between two agents |
| CrewAI, two-agent crew (OpenInference) | OTLP/JSON | 5 tool calls attributed to the right agent, timeout retried then unresolved, refused write |
| CrewAI, ReAct agents (OpenInference) | OTLP/JSON | agent spans only: the case says tool calls were not recorded rather than reporting a clean run |
| Claude Agent SDK with its bundled CLI (OpenInference) | OTLP/JSON | Bash and MCP tool failures with their messages, two Read calls detected as parallel |
| OpenHands | event file | unchanged |
| Robinhood Chain, ERC-8004, public feed | live identifiers | 7 live identifiers through the UI (directory agent, two identities, a missing identity, two wallets, a reverted transaction): every source attempt shown on the case page |

The Claude Agent SDK run used a local stand-in for the Messages API (`fake_messages_api.py`); the
SDK, CLI, tools, hooks and instrumentation are the real ones.

## Architectural limits found

1. **Instrumentation decides what is visible.** Solace reads OpenInference and GenAI attributes; it
   cannot recover what an instrumentor did not record (CrewAI ReAct tool calls; model calls for CrewAI
   and the Claude Agent SDK). Each gap is reported in the case, but fixing it needs upstream
   instrumentors or a framework-specific adapter (for CrewAI, its event bus).
2. **Recovery linking needs a target.** Incidents group calls by tool and target. For generic traces the
   target is the input, so a failure fixed with a different input (CrewAI's refused write to /srv, then
   a write to /tmp) is reported as unresolved. A per-tool "resource" key (path, URL, service) would fix
   this; it is not inferred today.
3. **Flat execution model.** Steps carry an actor, and agents and handoffs are kept, but span nesting
   (sub-agents inside tools, nested chains) is flattened. Deep multi-agent hierarchies need a parent
   reference on steps.
4. **One trace at a time.** There is no correlation across traces or services (an agent calling another
   agent's API produces two unrelated cases), and no live OTLP endpoint.
5. **One chain, one registry.** Chain code is configured for Robinhood Chain only. Other EVM chains
   need per-chain RPC, explorer and registry configuration; the code paths are otherwise generic.
6. **Synchronous investigations.** An identifier investigation runs inside one request (50 s, 900
   upstream calls). Full wallet histories or large API pulls need background jobs.
7. **Hand-curated directory.** Directory entries live in code with citations. A data-driven directory
   needs a review process so claims stay cited.

## Wallet history options (no new infrastructure)

| Option | Cost | Covers | Status |
| --- | --- | --- | --- |
| Public RPC scan (today) | $0 | Token transfers in ~60,000 recent blocks; nonce | Built |
| Blockscout public API | $0 | Every transaction | Built; refused by bot protection from servers, including production (`/api/v1/health`) |
| Blockscout PRO API, free key | $0 (free tier: 5 requests/s, 100,000 credits/day) | Every transaction, if Robinhood Chain is indexed there | Needs a key and a check that chain 4663 is covered; then only configuration |
| Alchemy, free tier | $0 under 30M compute units/month | Transfers (tokens, ETH, internal); not zero-value calls | Built (`SOLACE_ALCHEMY_*`); needs a key |
| Own indexer | Paid infrastructure | Everything | Not proposed |
