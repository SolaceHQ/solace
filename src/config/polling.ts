/**
 * Live polling budget.
 *
 * Every upstream RPC call a request causes is charged to the caller's per-client limiter
 * (SOLACE_RATE_REFILL, default 2 tokens/s; without SOLACE_CLIENT_IP_HEADER all clients share
 * one bucket). Robinhood Chain produces a block about every 126 ms, so a 24-block window
 * covers about 3 s and every refresh of it costs ~23 calls. These cadences keep Overview,
 * Transactions and Blocks, all visible at once, well below the refill rate.
 * Verified by src/lib/chain/polling-budget.test.ts; change them together with that test.
 */
export const LIVE_POLL_MS = {
  /** /api/v1/network: head, gas price, chain id (Overview, Blocks). */
  network: 10_000,
  /** /api/v1/block/latest: latest block with its transactions (Overview, Transactions). */
  latestBlock: 10_000,
} as const;

/**
 * Server-side lifetimes. Shorter than the poll interval, so a poll gets data at most this old,
 * while views and clients polling at about the same time share one upstream fetch.
 */
export const LIVE_CACHE_MS = {
  networkHead: 8_000,
  latestBlock: 8_000,
  /** The recent-blocks window (chart and block list): the expensive part, refreshed least often. */
  recentBlocks: 30_000,
} as const;
