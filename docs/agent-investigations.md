# Agent investigations: discovery, sources and the case model

Status on 2026-12-05: **built on the branch, not deployed.** Experimental.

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
| ERC-8004 registry | Experimental | Remote registration files (https:, ipfs:) are not fetched; inline `data:` files are parsed. Registration and transfer history comes from the registry's events over the whole chain (address-filtered queries of 10M blocks). |
| Public agent directory | Experimental | One entry (Nomad AI), read from Nomad's own documentation on 2026-12-05. Claims are not verified beyond what the chain can check. |
| Public feeds | Experimental | Only feeds in the directory are fetched (timeout, 64 KB cap, no redirects). Nomad AI's feed holds plain lines for the latest run, without timestamps: self-reported, not matched to transactions. |
| OpenTelemetry OTLP/JSON | Experimental | Spans without OpenInference or GenAI kinds are counted, not shown. Model calls are counted; prompts and completions are not kept. Stack traces are dropped. |
| OpenAI Agents SDK export | Experimental | The SDK redacts tool error details by default, so failures show that a tool failed, not why. |
| OpenHands event files | Experimental | Without the conversation record, the final status is unknown. |

Planned (not built): LangSmith and Langfuse APIs, live OTLP ingestion, CrewAI/AutoGen/LlamaIndex and
Claude Agent SDK traces verified through OpenTelemetry, other EVM chains, remote ERC-8004
registration files, platform profiles such as Rushr.

## Safety and limits

- Cases live in the visitor's anonymous workspace (`agent_cases`, deleted with it; latest 50 kept).
- Uploaded files: 5 MB, 20,000 spans, 10 executions; redacted by pattern (the ingestion patterns)
  before storage; the file is not kept. Server actions accept bodies up to 6 MB (`next.config.ts`).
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
