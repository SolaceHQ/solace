import "server-only";
import type { NetworkId } from "@/config/chains";
import { getAccountKinds, getTokenMetas } from "@/lib/chain/reads";
import type { Hex, TokenMeta, TokenRegistryInfo } from "@/lib/reconstruct/types";
import { attachIdentities } from "@/lib/tokens/enrich";
import { getRegistry, indexFor } from "@/lib/tokens/registry";
import { skeleton, symbolKey, type OfficialToken } from "@/lib/tokens/identity";

export interface TokenReport {
  schema: "solace.token.v1";
  network: NetworkId;
  address: Hex;
  isContract: boolean;
  meta: TokenMeta | null;
  registry: TokenRegistryInfo;
}

const registryInfo = (r: Awaited<ReturnType<typeof getRegistry>>): TokenRegistryInfo => ({
  source: r.source,
  fetchedAt: r.fetchedAt,
  snapshotDate: r.snapshotDate,
  officialCount: r.tokens.length,
  error: r.error,
});

export async function tokenReport(network: NetworkId, address: Hex): Promise<TokenReport> {
  const kinds = await getAccountKinds(network, [address]);
  const isContract = kinds[address] === "contract";
  const metas = isContract ? await getTokenMetas(network, [address]) : {};
  const { tokens, registry } = await attachIdentities(network, metas);
  return { schema: "solace.token.v1", network, address, isContract, meta: tokens[address] ?? null, registry: registryInfo(registry) };
}

export interface ResolveResult {
  query: string;
  matches: { address: Hex; symbol: string; name: string; kind: OfficialToken["kind"]; source: OfficialToken["source"] }[];
  registry: TokenRegistryInfo;
}

/** Resolve a ticker or name to OFFICIAL tokens only. Never returns self-reported tokens. */
export async function resolveOfficial(network: NetworkId, q: string): Promise<ResolveResult> {
  const registry = await getRegistry(network);
  const idx = indexFor(registry);
  const key = symbolKey(q);
  const skel = skeleton(q);
  const exact = idx.bySymbolKey.get(key) ?? [];
  const confusable = exact.length ? [] : (idx.bySkeleton.get(skel) ?? []);
  const byName = registry.tokens.filter((t) => key.length >= 3 && symbolKey(t.name).includes(key));
  const seen = new Set<string>();
  const matches = [...exact, ...confusable, ...byName]
    .filter((t) => !seen.has(t.address) && seen.add(t.address))
    .slice(0, 8)
    .map((t) => ({ address: t.address, symbol: t.symbol, name: t.name, kind: t.kind, source: t.source }));
  return { query: q, matches, registry: registryInfo(registry) };
}
