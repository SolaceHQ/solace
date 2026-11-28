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

Public RPC constraints (measured): no `debug_*`/`trace_*`, `eth_getLogs` max 30,000 blocks without an address filter (10,000,000 with one), max 10,000 results, rate limited, no historical state.

## Testing

- `npm test`: engine tests against transactions recorded verbatim from mainnet (`npm run record-fixtures` refreshes them).
- End-to-end UI checks were run with Playwright against a production build.

## API

`GET /api/v1/tx/{hash}`, `/api/v1/address/{address}?windows=1-4&before=N`, `/api/v1/address/{address}/explorer`, `/api/v1/block/{n|latest}`, `/api/v1/network`, `/api/v1/health`. Add `?network=testnet` for testnet.
