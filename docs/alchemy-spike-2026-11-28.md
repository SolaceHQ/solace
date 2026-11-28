# Alchemy free-tier verification spike: Robinhood Chain (2026-11-28)

Verification only. Nothing was integrated into Solace. Free tier only; no upgrade, no paid features enabled. The API key was supplied through the environment's network-secret mechanism (injected as `Authorization: Bearer`, the header form Alchemy documents) and was never visible to code or logs. Alchemy usage during the spike: ~2,100 CU (Alchemy's per-method CU table applied to every call) of the free 30,000,000 CU/month.

Endpoint: `https://robinhood-mainnet.g.alchemy.com/v2`. `eth_chainId` returned `0x1237` (4663). Head was 3 blocks ahead of the public RPC at the time of the check. JSON-RPC batching works.

## Results

### 1. Historical wallet transfers, including internal ETH: **works**

- `alchemy_getAssetTransfers` returned external, ERC-20 and **internal** transfers on Robinhood Chain Mainnet, with block timestamps, raw values and pagination (`pageKey`, up to 100 per page in the test).
- History reaches back to early chain history: the oldest external transfer into WETH is block 9,482 (2026-05-22); the oldest internal transfer out of the V4 PoolManager is block 155,816 (2026-06-23). Block 1 is 2026-04-30.
- Independent cross-check of an internal transfer the public RPC cannot see: in tx `0x65853fb2…`, Alchemy reports internal ETH PoolManager → `0x520e…8aa7` (0.893265103210633542 ETH) and `0x520e…8aa7` → WETH contract for the same amount. The WETH contract's **archive balance delta across the block was exactly 893,265,103,210,633,542 wei**. The intermediate contract's delta was 0 (pass-through), as expected.
- Address filters work in both directions (`fromAddress`, `toAddress`), so "who sent value to this contract" (external transfers into it) is available.

### 2. Historical state: **works**

- `eth_call` and `eth_getBalance` at arbitrary past blocks succeed (tested blocks 200,000; 50,000,000; 120,000,000; and around a recorded approval and spend).
- The public RPC returns `historical state … is not available` for the same queries.
- Example: allowance of the router on `semigenius` for the swap sender was `uint256 max` at the block before the approval, after it, before the spend and after the spend. This lets Solace confirm allowance state directly instead of inferring it only from Approval events.

### 3. Log queries, coverage and rate limits: **logs are worse than the public RPC**

- Free tier `eth_getLogs`: *"Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range … Upgrade to PAYG for expanded block range."* This applied with or without an address filter.
- Public RPC for comparison: 30,000 blocks without an address filter, 10,000,000 with one. Solace's log-based features must stay on the public RPC.
- Rate: 40 concurrent `eth_blockNumber` calls all succeeded in 392 ms (no 429s). Sustained throughput beyond the documented 300 CU/s was not tested.

### 4. Tracing: **not available at $0**

- `debug_traceTransaction` (callTracer, prestateTracer) and `debug_traceBlockByNumber`: *"is not available on the Free tier - upgrade to Pay As You Go, or Enterprise for access."*
- `trace_transaction`, `trace_block`, `arbtrace_transaction`: *"is not available on the ROBINHOOD_MAINNET"* (not offered on this chain at any tier).
- `eth_getTransactionBySenderAndNonce`: not available on Robinhood Mainnet.
- Internal call trees and revert reasons therefore remain unavailable at $0. Internal **ETH value** movements are the exception, through the Transfers API (result 1).

## Comparison with the public RPC

| Capability | Public RPC | Alchemy free | Improvement |
|---|---|---|---|
| Wallet history | Token transfers in ~1-hour windows | Full history, paginated, with timestamps | Large |
| Internal ETH transfers | Not visible | Visible (cross-checked against archive balance) | Large, new capability |
| Historical state (allowances, balances) | Recent blocks only | Any block | Large, new capability |
| Contract interaction (value into a contract) | Not available | External transfers by `toAddress` | Partial (value-carrying calls only) |
| Event logs | 30k / 10M block ranges | 10-block range | Worse: keep public RPC |
| Call traces, revert reasons | No | No (PAYG or unavailable) | None |
| Sender/nonce lookup | No | No | None |

## Recommendation

Integration is justified for three capabilities only: **transfer history (including internal ETH), archive state reads, and transfers into a contract**. Everything else stays on the public RPC.

### Proposed architecture: optional server-side provider with public RPC fallback

1. **Capability interfaces, not vendor calls.** Add `src/lib/chain/providers/` with small typed interfaces: `TransferHistorySource` (`transfersFor(address, direction, range, page)` returning normalized `TransferRecord`s), and `ArchiveStateSource` (`call(to, data, block)`, `balance(address, block)`). Feature code depends only on these interfaces.
2. **Two implementations.**
   - `PublicRpcSource` (always present): the existing log-window scan for transfers; archive reads report `unavailable` beyond recent state.
   - `AlchemySource` (optional): enabled only when `SOLACE_ALCHEMY_URL` is set server-side. The key stays out of code: it is sent as a bearer header from a server-only variable or injected by the deployment's secret proxy. It is never sent to the browser.
3. **Routing and fallback.** A resolver picks Alchemy for the three capabilities when configured and healthy, and falls back to the public RPC on missing config, errors, 429s or an exhausted budget. `eth_getLogs`, receipts, blocks and finality always use the public RPC.
4. **Budget guard.** Track estimated CU per provider (from Alchemy's published table) with a monthly cap below 30M and a daily soft cap. When either cap is reached, the provider is skipped until reset. Combined with the existing immutable-data cache, the budget only covers fresh history.
5. **Provenance and attribution.** Data from Alchemy is attributed to its source in the output (`source: "alchemy-transfers"` or `"public-rpc"`), and coverage is stated. Internal ETH transfers are labelled as indexed by a third party unless cross-checked. Where cheap (a single recipient), Solace cross-checks with an archive balance delta and upgrades the label when it matches.
6. **Avoiding lock-in.** Normalized types, capability flags and env-only configuration mean an equivalent source (for example a future paid HyperSync or a self-hosted indexer) can be added behind the same interfaces without touching feature code. Tests use recorded cassettes for each implementation.

### What it would change for Phase 1

- Wallet pages: full transfer history (tokens and internal ETH) instead of 1 to 4 hour windows; the explorer-history tab (audit H7) no longer depends on the bot-protected Blockscout API.
- Transaction pages: native ETH legs that are currently notes (for example V4 swaps paying out ETH) can be shown as internal movements, with attribution.
- Approvals: allowance state can be read before and after a spend, strengthening approval links from inferred towards verified.
- Contract view: value-carrying callers of a contract become listable.
- Still blocked at $0: call traces and revert reasons, nonce-chain linking, long-range log search on Alchemy.

### Costs and risks

- $0 within 30M CU/month. Rough capacity at free-tier prices: about 250,000 transfer-history pages, or 1.1M archive `eth_call`s per month, or a mix.
- No SLA on the free tier, and a single vendor for these three capabilities. Mitigated by fallback, caching and the provider interfaces.
- The free tier's log limit (10 blocks) and tracing restrictions may change. The spike results are dated so they can be re-run.
