# Infrastructure evaluation: indexed data for Solace (2026-11-28)

Decision record. No provider has been integrated. Facts are quoted from official documentation fetched on 2026-11-28 or measured directly against Robinhood Chain mainnet (marked **measured**). Anything not confirmed is marked **unverified**.

## Requirement baseline (measured)

- Mainnet sample: 42,348 logs in 2,400 blocks (6 windows of 400 blocks across ~600,000 blocks) = 17.6 logs per block; 18,253 ERC-20 `Transfer` logs = 7.6 per block.
- Block time 121 ms (derived over 10,000 blocks) = ~714,000 blocks per day.
- Therefore ~12.6M logs/day and ~5.4M token transfers/day. Indexing the whole chain is a high-volume workload from day one.
- Public RPC today: no `debug_*`/`trace_*`, no sender/nonce lookup, no historical state, `eth_getLogs` capped at 30,000 blocks (10,000,000 with an address filter, 100,000 when a topic has OR values), 10,000 results per query, rate limited.

## Options

### A. Envio HyperSync / HyperRPC

| Area | Finding | Source |
|---|---|---|
| Robinhood support | Listed: "Robinhood 4663 https://robinhood.hypersync.xyz … https://robinhood.rpc.hypersync.xyz". Testnet (46630) not listed. | docs.envio.dev/docs/HyperSync/hypersync-supported-networks |
| Freshness | `/height` returned 125,073,299 while the RPC head was 125,073,300 | **measured** |
| Access | "HyperSync and HyperRPC need an API token. Requests without one are rejected with HTTP 401." Personal accounts get one free token. HyperRPC returned 401 without a token. | docs.envio.dev/docs/HyperSync/api-tokens; **measured** |
| History / wallets / contracts | Query selections over logs, transactions, traces and blocks; transaction selection filters by `from`/`to`. No block-range cap. | docs.envio.dev/docs/HyperSync/hypersync-query |
| Tracing / internal transfers | "Traces are served from separate endpoints … eth-traces, base-traces and gnosis-traces. Access is on request." Robinhood traces: not offered. | same |
| Free tier at $0 | "HyperSync has a Free package with a fair-use rate limit … They're for building and testing". HyperSync "Paid from $70/mo"; HyperRPC "$4 per 1M requests … free for development". | envio.dev/pricing (FAQ) |
| Reliability | "The self-serve plans don't carry an SLA." SLAs only on Dedicated/Custom plans. | envio.dev/pricing |

Assessment: the best bulk-scan engine (full history, address filters, no range caps), but the free package is explicitly for building and testing. Production use is not sustainable at $0. No traces for Robinhood.

### B. Alchemy

| Area | Finding | Source |
|---|---|---|
| Robinhood support | Official Robinhood Chain quickstart with mainnet and testnet endpoints (`robinhood-testnet.g.alchemy.com/v2/…`). Robinhood's own docs name Alchemy as the recommended provider. | alchemy.com/docs/reference/robinhood-chain-api-quickstart; docs.robinhood.com/chain/connecting |
| Wallet history incl. internal transfers | `alchemy_getAssetTransfers`: "Internal transfer data is available only on Ethereum Mainnet, … Robinhood Chain Mainnet, …" Supports from/to address, categories, pagination. | alchemy.com/docs/data/transfers-api/…/alchemy-get-asset-transfers |
| Historical state | Free tier: "Full Archive Data ✓" | alchemy.com/docs/reference/pricing-plans |
| Tracing | Robinhood method list (56 methods) has `debug_executionWitness*` but no `debug_trace*` or `trace_*`. Per-chain feature matrix is rendered dynamically and could not be read. **Unverified** for Robinhood. | alchemy.com/docs/chains/robinhood-chain/llms.txt |
| Free tier at $0 | "Base Compute Units 30,000,000" per month; "Base Throughput (CUs/second) 300". Costs: `alchemy_getAssetTransfers` 120 CU, `eth_getLogs` 60 CU, `eth_getBlockReceipts` 20 CU, `debug_traceTransaction` 40 CU. PAYG $0.525/M CU. | alchemy.com/docs/reference/pricing-plans; …/compute-unit-costs |
| Reliability | "Custom SLAs ✗" on Free and PAYG. Free throughput can burst above base "based on available capacity". | pricing-plans |
| `eth_getLogs` range limits on Robinhood | **Unverified** | — |

Assessment: the only option that adds what Solace cannot get today (wallet history with internal ETH transfers, archive state) inside a documented $0 allowance. 30M CU/month is about 250,000 transfer-history calls or 500,000 log queries per month. Tracing on Robinhood is unverified.

### C. Self-hosted indexer

| Building block | Finding | Source |
|---|---|---|
| Own Robinhood node | "64 GB RAM (128 GB recommended)", "Several TBs of data", needs an L1 execution and beacon endpoint; "archive nodes must sync from scratch" and need "substantially more disk capacity". | docs.robinhood.com/chain/run-a-full-node |
| Neon Postgres free | "100 CU-hours/project", "1 GB/project, 20 GB account total", scale to zero after 5 min. | neon.com/docs/introduction/plans |
| Supabase free | "500 MB database size", "Free projects are paused after 1 week of inactivity." | supabase.com/pricing |
| GitHub Actions (private repo) | Included compute "$12 USD" per month on GitHub Free (Linux $0.006/min, about 2,000 minutes); "The shortest interval … is once every 5 minutes"; schedules "can be delayed" and "some queued jobs may be dropped". | docs.github.com billing and events pages |

Assessment: whole-chain indexing is not viable at $0. At ~5.4M transfers/day, even ~100 bytes per row exceeds Neon's 1 GB in about two days, and a 5-minute schedule needs ~8,600 runner minutes/month against ~2,000 included. Running a node is far outside $0. A free Postgres is suitable only for Solace's own small data: saved investigations, hosted reports, and later Phase 3/4 ingested traces.

## Fit against the roadmap

| Need | Public RPC (today) | HyperSync | Alchemy free | Self-hosted at $0 |
|---|---|---|---|---|
| P1 wallet history beyond ~1 hour | ✗ | ✓ (dev only) | ✓ Transfers API | ✗ volume |
| P1 internal ETH transfers | ✗ | ✗ Robinhood | ✓ documented for Robinhood Mainnet | ✗ needs tracing node |
| P1 contract interaction (who calls a contract) | ✗ | ✓ to-address filter (dev only) | ✓ partial: transfers by to-address | ✗ volume |
| P1 historical allowances / balances | ✗ no archive | ✗ | ✓ archive | ✗ |
| P1 call traces / revert reasons | ✗ | ✗ Robinhood | Unverified | ✗ |
| P1 hosted reports, cross-device investigations | ✗ | ✗ | ✗ | ✓ Neon free (small data) |
| P3 ingestion API, P4 agent traces | — | — | — | ✓ Neon free initially |
| Cost at $0 sustained | ✓ | ✗ (dev only, $70/mo prod) | ✓ within 30M CU | ✓ only for small own data |
| SLA | none | none on self-serve | none on Free | n/a |

## Recommendation

1. **Alchemy free tier as an optional, server-side data provider**, behind Solace's existing data-source layer, with the public RPC kept as the fallback. It is Robinhood's recommended provider, documents internal transfers and archive data for Robinhood Mainnet, and fits Phase 1 usage inside 30M CU/month. Before building on it, run a 1-day keyed verification spike to confirm on Robinhood: Transfers API results (including `internal`), archive `eth_call` at past blocks, `eth_getLogs` limits, and whether `debug_traceTransaction` is available. Cost $0. Risk: single vendor, no SLA. Mitigated by the RPC fallback and by caching.
2. **Neon free Postgres later, for Solace's own data only** (hosted reports, saved investigations, and Phase 3/4 ingested traces). Not as a chain indexer. Cost $0 within 1 GB per project.
3. **Do not adopt HyperSync for production now.** Its free package is for building and testing, and production starts at $70/month. Revisit when Phase 3/4 needs bulk backfills and there is budget.
4. **Do not self-host a node or a full-chain indexer.** Not viable at $0 given measured chain volume and Robinhood's hardware requirements.

What stays blocked even with Alchemy: full internal call trees and revert reasons on Robinhood, unless the keyed spike shows `debug_traceTransaction` is available.
