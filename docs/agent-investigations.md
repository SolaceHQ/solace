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
| Nomad agent token (experimental) | `nomad:agent:14`, `eip155:4663:<NomadAgents>:<id>` | NomadAgents (token, creator, package hash, mint transaction), the account factory (creator's account and owner), the agent wallet (inferred) and its operations paid by Nomad's paymaster |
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
| Nomad agents (on-chain) | Experimental | Nomad's run records: what a run checked, what its models answered, and why it traded or not. A run that made no trade leaves nothing on-chain, and operations a bundler refused before submitting them never reach it. The token ↔ wallet link is inferred (see "Nomad agents"). Only the newest 25 operations of an account are decoded; older ones are counted. |
| Public agent directory | Experimental | One entry (Nomad AI), read from Nomad's own documentation on 2026-12-05. Claims are not verified beyond what the chain can check. |
| Public feeds | Experimental | Only feeds in the directory are fetched (timeout, 64 KB cap, no redirects). Nomad AI's feed holds plain lines for the latest run, without timestamps: self-reported, not matched to transactions. |
| OpenTelemetry OTLP/JSON | Experimental | Spans without OpenInference or GenAI kinds are counted, not shown. Model calls are counted; prompts and completions are not kept. Stack traces are dropped. |
| OpenAI Agents SDK export | Experimental | The SDK redacts tool error details by default, so failures show that a tool failed, not why. |
| OpenHands event files | Experimental | Without the conversation record, the final status is unknown. |
| CrewAI (through OpenTelemetry) | Experimental | OpenInference's CrewAI instrumentor (1.1.31, CrewAI 1.15) records tool calls only for agents using function calling; text (ReAct) agents produce agent spans only, and the case says so. No model-call spans. |
| Claude Agent SDK (through OpenTelemetry) | Experimental | OpenInference's instrumentor records tool calls (built-in and MCP) through the SDK's hooks, with errors; no model-call spans. |

Planned (not built): LangSmith and Langfuse APIs, live OTLP ingestion, AutoGen and LlamaIndex traces
verified through OpenTelemetry, other EVM chains, remote ERC-8004 registration files, platform profiles
such as Rushr, Nomad run records (see below).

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
- `src/lib/discovery/__fixtures__/nomad-recording.json`: the same for six Nomad subjects (agent tokens
  #5, #14, #1 and a missing #999, an agent wallet, a creator's main account), recorded separately with
  `SOLACE_LIVE_ONLY=nomad` added to the command above.
- `src/lib/discovery/sources/__fixtures__/nomad-ops.json`: 13 real transactions and receipts, one of each
  kind of operation Nomad's paymaster paid for, and all 14 Minted logs. `nomadDecode.test.ts` checks the
  decoder against a separate decoding of the same calldata and against each receipt.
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

## Nomad agents (experimental)

[Nomad](https://www.thenomad.website) agents trade on Robinhood Chain from ERC-4337 smart accounts whose gas
Nomad's paymaster pays. Solace reads Nomad's public chain records only: no Nomad account, no API key, no
private data. Source: the verified NomadAgents contract and Nomad's public repository (read, not run).

**Feature flag.** The connector is off unless `SOLACE_NOMAD_ENABLED=1`. Off, Solace behaves as it did
before the connector existed: `nomad:agent:<id>` and the NomadAgents CAIP form are not recognised (they are
treated as workspace references and the ERC-8004 registry check, as before), wallet investigations make no
Nomad lookups, and neither Nomad connector row nor the `nomad:agent:5` example is listed on
`/app/investigate` or in `/api/v1/discover`. The flag is read per request (`src/lib/discovery/nomadFlag.ts`).
The directory entry for Nomad AI (`nomad:nomad-ai`) predates the connector and is unaffected.

| Contract | Address (Robinhood Chain mainnet) |
| --- | --- |
| NomadAgents (ERC-721 "Nomad Agents") | `0x3f122ea365e4b6b576d859fdf70b17080290bb4f`, from block 121,600,350 |
| NomadPaymaster | `0x9378d47a2e4a1bdb3d03a0828b762f9ada4cb8b7` |
| EntryPoint v0.7 | `0x0000000071727de22e5e9d8baf0edac6f37da032` |
| Account factory (Alchemy Modular Account v2) | `0x00000000000017c61b5bee81050ec8efc9c6fecd` |
| Stoa router | `0x2f2804fad735a38015650f32f95ad5e08d6b3ee5` |

What each claim rests on:

| Claim | Basis | How |
| --- | --- | --- |
| Token #n exists, its name, package hash, creator and holder | Verified | `agent(n)`, `ownerOf(n)` and the `Minted` event |
| The creator account, its owner and its role (main account or agent wallet) | Verified | The factory's `SemiModularAccountDeployed` event; salt 0 is a main account (Nomad's convention) |
| Token #n runs from agent wallet W | Inferred (high or medium confidence) | Not recorded on-chain. W's salt holds its set-up time; the same owner's main account minted #n within 300 seconds after it (2 to 40 seconds in every case seen). High when it is the only mint within the window and at most 120 seconds after. All the owner's wallets are linked together: a token two wallets would claim is linked to neither, whether the investigation starts from the token or from a wallet |
| What an operation did | Verified | The operation's calldata, decoded (approve, Stoa swap, transfer, ETH send, mint), and its share of the receipt's logs |
| Which key signed it: the owner key or a session key | Derived | The nonce key's validation entity: 0 is the owner key; another is a session key, and flag 2 means the operation installed it |
| A session key on an agent wallet is Nomad's runner | Inferred | Nomad's wallet code installs one for its hosted runner, limited to approvals and Stoa swaps. The chain records the key, not who holds it. On a main account a non-owner key is shown only by its entity number |
| The account's owner | Verified, at deployment | The factory event records the owner when the account was deployed; a later change of owner is not checked |
| A swap is consistent | Verified | Amount paid equals `amountIn`, amount received ≥ `minOut`, and the router's own event reports the same amounts |
| A swap could not be reconciled | Derived (medium) | One of the three checks fails on a successful operation. Fee-on-transfer tokens or a route that pays out from a pool also cause this, so it is not reported as a loss. Failed operations are reported once, as failed: their transfers were undone, so no swap check or payout finding is made for them |
| Each swap's amounts | Verified | Stoa's router emits one swap event at the end of each swap, so an operation's logs are cut there: each swap is checked against its own payment, payout and router event (tokens, amounts and recipient). Several swaps of the same pair in one operation keep their own amounts. If the router events do not pair one to one with the swap calls, no amount is attributed to any swap and nothing is added up across them; the case says the swaps could not be checked one by one |

Every operation is one step of an "On-chain activity" record. Steps are operations, not runs.
A bundle can carry several operations of one account; each `UserOperationEvent` is matched to its operation by
sender and nonce, and only the logs after the EntryPoint's `BeforeExecution` event are split between them.
If the operations cannot be read (an RPC failure or rate limit), the token and account evidence is kept, the
operations source is marked as an error, and the case says the gap is not evidence of inactivity.

**Validation (2026-12-07, chain head 131,871,134).** All 120 operations Nomad's paymaster had paid for
(16 accounts: 9 main accounts and 7 agent wallets; 14 tokens minted) were decoded; every one succeeded.
76 contained a Stoa swap: in all 76 the amount paid equalled `amountIn`, the amount received was at least
`minOut`, and the router's event agreed. 4 swaps paid out to an address other than the account: all were
NOMAD → USDG from a main account to Nomad's treasury. Agent wallets: 31 runner operations, 7 key
installations (one per wallet), and 7 owner operations, each a transfer to the same owner's main
account. One main-account operation sent 0.0001 ETH while deploying the account; it is shown as an
ETH send, not as an account set-up. 7 of the 14 tokens
were linked to a wallet by the rule above (re-checked on 2026-12-07 at head 132,095,747: 122 operations, all
decoded, none failed, no bundle with more than one operation; 9 tokens now link one-to-one to 9 wallets, the
nearest competing mint 3,053 seconds away and the owner's wallets at least 12,094 seconds apart); the others have no agent wallet of the same owner close
before the mint (uploaded packages, or wallets not yet deployed).

**Timeouts and partial history.** Log scans query 10M blocks at a time. A query that times out, or that
the RPC refuses as too large, is split in half and both halves retried, down to 50,000 blocks, using at most
24 extra queries per investigation. Every retry still goes through the RPC client, so its rate limiting,
429 backoff, per-investigation call cap (900) and 50-second deadline are unchanged; a rate limit, the cap
or the deadline is never answered with more queries. Ranges that still cannot be read are listed in the
case's limitations with their block numbers and reason. What was read is kept. Counts become lower bounds
("at least"), no absence is claimed (not "no operations", not "not a Nomad account"), and no wallet is
linked to a token when part of the owner's wallet or mint history is missing. Checked live on 2026-12-07:
the RPC's real "too large" refusals were split down to 30,000 blocks and completed, and an injected timeout
gave exactly the same 14 tokens as an uninterrupted scan.

**RPC limits.** The public RPC has no historical state (`eth_call` and `eth_getCode` at past blocks
fail), so deployment blocks and history come from events. Log queries filtered by address can span
10M blocks (about 2 queries from Nomad's first block today); unfiltered ones are capped at 30,000
blocks. Bursts are refused with HTTP 429, so Nomad's batches are 6 calls each. Measured live on
2026-12-07: 14 upstream calls and 0.7 s for a token without a wallet, 89 calls and 2 s for token #5,
157 calls and 5.3 s for a creator's main account including the generic wallet scan (the per-case
cap is 900 calls and 50 s).

**Not read (planned).** Nomad's run records are private to each agent's creator. Nomad's hosted MCP
server could expose them with the creator's consent, but its OAuth grant has a single scope that also
allows pausing, resuming and running agents and changing their limits, so Solace does not connect to
it. Nomad AI, the platform's own demo agent, uses plain wallets and stays a directory entry.

