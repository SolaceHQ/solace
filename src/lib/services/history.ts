import "server-only";
import type { NetworkId } from "@/config/chains";
import { getHead, getTokenMetas } from "@/lib/chain/reads";
import { FALLBACK_TEXT, providerStatus, transferHistorySource } from "@/lib/chain/providers/resolve";
import type { FallbackReason, TransferRecord } from "@/lib/chain/providers/types";
import type { Hex, TokenMeta } from "@/lib/reconstruct/types";
import { attachIdentities } from "@/lib/tokens/enrich";

export type WalletHistory =
  | {
      schema: "solace.history.v1";
      available: true;
      network: NetworkId;
      address: Hex;
      direction: "in" | "out";
      source: "alchemy";
      records: TransferRecord[];
      nextCursor: string | null;
      tokens: Record<string, TokenMeta>;
      notes: string[];
    }
  | { schema: "solace.history.v1"; available: false; network: NetworkId; address: Hex; direction: "in" | "out"; reason: FallbackReason; detail: string };

const PAGE = 50;
/** Token metadata is read for at most this many distinct tokens per page (route cap depends on it). */
export const HISTORY_TOKEN_LIMIT = 30;

/** Full transfer history for one direction from the optional provider; explicit fallback otherwise. */
export async function walletHistory(network: NetworkId, address: Hex, direction: "in" | "out", cursor: string | null): Promise<WalletHistory> {
  // Configuration check first: an unconfigured provider costs no upstream call.
  const provider = providerStatus(network).alchemy.configured ? transferHistorySource(network, await getHead(network)) : null;
  if (!provider) return { schema: "solace.history.v1", available: false, network, address, direction, reason: "not-configured", detail: FALLBACK_TEXT["not-configured"] };
  const res = await provider.transfersFor(address, direction, cursor, PAGE);
  if (!res.ok) return { schema: "solace.history.v1", available: false, network, address, direction, reason: res.reason, detail: FALLBACK_TEXT[res.reason] ?? res.detail };
  const allTokens = [...new Set(res.data.records.map((r) => r.token).filter((t): t is Hex => !!t))];
  const tokenAddrs = allTokens.slice(0, HISTORY_TOKEN_LIMIT);
  const metas = tokenAddrs.length ? await getTokenMetas(network, tokenAddrs) : {};
  const { tokens } = await attachIdentities(network, metas);
  return {
    schema: "solace.history.v1",
    available: true,
    network,
    address,
    direction,
    source: "alchemy",
    records: res.data.records,
    nextCursor: res.data.nextCursor,
    tokens,
    notes: [
      "Indexed by Alchemy's Transfers API (third-party index). Amounts are raw integers from the provider; token metadata and official status are read by Solace.",
      "Internal ETH transfers are included as reported by the provider. Contract calls that move no value do not appear.",
      ...(allTokens.length > HISTORY_TOKEN_LIMIT
        ? [`Token metadata was loaded for ${HISTORY_TOKEN_LIMIT} of the ${allTokens.length} tokens on this page; the others show raw amounts.`]
        : []),
    ],
  };
}
