import "server-only";
import type { NetworkId } from "./chains";

/**
 * Optional indexed-data providers. Server-side only. Nothing here is required:
 * with no configuration Solace uses the public RPC alone.
 *
 * Alchemy (free tier, verified 2026-11-28, docs/alchemy-spike-2026-11-28.md):
 *   SOLACE_ALCHEMY_URL_MAINNET  e.g. https://robinhood-mainnet.g.alchemy.com/v2
 *   SOLACE_ALCHEMY_URL_TESTNET  e.g. https://robinhood-testnet.g.alchemy.com/v2
 *   SOLACE_ALCHEMY_KEY          optional. Sent as "Authorization: Bearer". Leave unset when a
 *                               secret-injecting proxy adds the header. Never put the key in the URL.
 *   SOLACE_ALCHEMY_MONTHLY_CU   monthly compute-unit cap (default 25,000,000; free tier is 30,000,000)
 *   SOLACE_ALCHEMY_DAILY_CU     daily soft cap (default 800,000)
 */
export interface AlchemyConfig {
  url: string;
  key: string | null;
  monthlyCu: number;
  dailyCu: number;
}

export function alchemyConfig(network: NetworkId): AlchemyConfig | null {
  const url = process.env[`SOLACE_ALCHEMY_URL_${network.toUpperCase()}`]?.trim();
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(u.hostname)) return null;
  } catch {
    return null;
  }
  return {
    url,
    key: process.env.SOLACE_ALCHEMY_KEY?.trim() || null,
    monthlyCu: Number(process.env.SOLACE_ALCHEMY_MONTHLY_CU) || 25_000_000,
    dailyCu: Number(process.env.SOLACE_ALCHEMY_DAILY_CU) || 800_000,
  };
}
