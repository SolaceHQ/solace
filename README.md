# Solace

Execution reconstruction for **Robinhood Chain**. Solace turns raw transactions and logs into explainable timelines, asset flows and entity relationships, with every conclusion labelled as verified, derived or inferred and tied to on-chain evidence.

Working product name: Solace. Branding lives in `src/config/brand.ts` and `src/components/brand/Logo.tsx`.

## Quick start

```bash
npm install
npm run dev          # http://localhost:3000
npm run check        # typecheck + lint + unit tests + production build
```

Behind an HTTP proxy, Node's fetch needs `NODE_USE_ENV_PROXY=1` (Node >= 22.21).

## Architecture

```
src/
  config/            chains (verified network config), rpc.server (server-only endpoints), brand, navigation
  lib/chain/         JSON-RPC client (bounded concurrency, 429 backoff, typed errors), chain reads
  lib/decode/        event + function signature registry, log and calldata decoding
  lib/reconstruct/   PURE reconstruction engine (tx, wallet) + types. Unit-tested on real fixtures
  lib/services/      orchestration: fetch -> analyze -> enrich -> reconstruct
  lib/server/        API wrapper (validation, rate limit, error mapping), TTL cache
  lib/client/        browser storage (local-first workspace), data hook, report export
  app/api/v1/        read-only JSON API
  app/(app)/         product UI
  components/        UI primitives, investigation views, app shell
```

Reconstruction is a pure function of chain data, which keeps it deterministic, testable and safe to ship daily.

## Data sources

| Source | Use | Verified |
|---|---|---|
| `rpc.mainnet.chain.robinhood.com` (chain 4663) | All verified data | eth_chainId = 0x1237 |
| `rpc.testnet.chain.robinhood.com` (chain 46630) | Testnet | eth_chainId = 0xb626 |
| Blockscout API (`robinhoodchain.blockscout.com`, testnet explorer) | Optional full address history | Testnet reachable; mainnet blocks server requests with bot protection from some hosts |

| Alchemy (optional, free tier, `SOLACE_ALCHEMY_URL_*`) | Internal ETH transfers, full wallet transfer history, archive state (allowance checks, balance cross-checks) | Provenance `indexed`; internal transfers upgraded to `verified` only when archive balance deltas reconcile |
| `api.robinhood.com/rhj/assets` | Official stock token registry (free, documented, 60 req/s) for verified token identity | Docs table uses the same endpoint; on-chain `uid()` matches registry ids |

Finality: Robinhood's three stages (soft, posted to Ethereum, Ethereum finality) from the RPC's `safe`/`finalized` tags and NodeInterface `findBatchContainingBlock` (`src/lib/finality`, `GET /api/v1/finality/{block}`).

Token identity: official status is decided by contract address against Robinhood's docs and asset registry, cross-checked on-chain (`uid()`, `symbol()`); look-alikes are flagged (`src/lib/tokens`).

Optional provider (`src/lib/chain/providers`): feature code requests a capability, never a vendor. Every call reserves compute units against daily and monthly caps before sending, is cached (immutable data permanently, recent data briefly), concurrency limited, retried once on 429 and guarded by a circuit breaker. Responses are schema-validated and discarded whole if any record is malformed. Any failure (not configured, budget exhausted, rate limited, unavailable, malformed, circuit open) falls back to the public-RPC result with the reason shown in the UI.

Public RPC constraints (measured): no `debug_*`/`trace_*`, no `eth_getTransactionBySenderAndNonce`, `eth_getLogs` max 30,000 blocks without an address filter (10,000,000 with one, but 100,000 when a topic position has several OR values), max 10,000 results, rate limited, no historical state.

## Testing

All tests run offline and deterministically from recorded Robinhood Chain data.

| Command | What it runs |
|---|---|
| `npm test` | Vitest: engine, decoding coverage, security, and service tests replayed from JSON-RPC cassettes |
| `npm run e2e` | Playwright (desktop + mobile) against a production build and a mock RPC replaying `e2e/cassettes/e2e.json` (run `npm run build` first) |
| `npm run check` | typecheck, lint, unit, build, e2e |
| `npm run test:record` / `npm run e2e:record` | Re-record cassettes from the live public RPC (needs network) |

Cassettes pin the chain head, so every derived query is identical between record and replay (`test-support/cassette.ts`).

## Security model

- Rate limiting identifies clients only by a header the operator declares (`SOLACE_CLIENT_IP_HEADER`); see `.env.example`. On Vercel: `SOLACE_CLIENT_IP_HEADER=x-vercel-forwarded-for` (set it for Preview and Production; see [docs/deployment.md](docs/deployment.md)). The value must be a single valid IP; anything else uses the shared bucket. Raw client IPs are never logged or stored. On Vercel the header is also used automatically when the variable is unset (`VERCEL=1`); `none` forces the shared bucket. Live polling and investigations use separate per-client buckets, and one request's debt is bounded to one bucket.
- Each API request has a hard cap on upstream RPC calls, is post-charged for the calls it caused, and draws from a global upstream budget.
- Upstream error text is never returned to clients; logs strip URLs and long tokens.
- Documents carry a nonce-based CSP; API responses carry `default-src 'none'`. HSTS is set.

## API

`GET /api/v1/tx/{hash}`, `/api/v1/address/{address}?windows=1-4&before=N`, `/api/v1/address/{address}/explorer`, `/api/v1/block/{n|latest}`, `/api/v1/network`, `/api/v1/health`. Add `?network=testnet` for testnet.

## Licence

Only the Python SDK is licensed: everything in [`sdk/python/`](sdk/python) is under the Apache License,
Version 2.0 ([`sdk/python/LICENSE`](sdk/python/LICENSE)). That licence does not apply to any other
part of this repository.
