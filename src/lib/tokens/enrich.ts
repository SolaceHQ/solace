import "server-only";
import { encodeFunctionData, parseAbi } from "viem";
import type { NetworkId } from "@/config/chains";
import type { Hex, TokenMeta } from "@/lib/reconstruct/types";
import { rpcBatch } from "@/lib/chain/rpc";
import { cache, TTL } from "@/lib/server/cache";
import { classifyToken } from "./identity";
import { getRegistry, indexFor, type RegistryState } from "./registry";

const uidAbi = parseAbi(["function uid() view returns (bytes32)"]);
const UID_DATA = encodeFunctionData({ abi: uidAbi, functionName: "uid" });

/** On-chain uid() for official stock tokens only (one eth_call each, cached permanently). */
async function readUids(network: NetworkId, addresses: Hex[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const missing = addresses.filter((a) => {
    const hit = cache.get<string | null>(`uid:${network}:${a}`);
    if (hit !== undefined) out[a] = hit;
    return hit === undefined;
  });
  if (!missing.length) return out;
  const res = await rpcBatch<Hex>(network, missing.map((a) => ({ method: "eth_call", params: [{ to: a, data: UID_DATA }, "latest"] })));
  missing.forEach((a, i) => {
    const r = res[i];
    const v = r.ok && /^0x[0-9a-f]{64}$/i.test(r.value) ? r.value.toLowerCase() : null;
    out[a] = v;
    if (v) cache.set(`uid:${network}:${a}`, v, TTL.immutable);
  });
  return out;
}

/**
 * Attach a TokenIdentity to every token meta (returns new objects; cached metas are not mutated).
 * The registry is consulted once per call; uid() is read only for addresses the registry lists.
 */
export async function attachIdentities(
  network: NetworkId,
  tokens: Record<string, TokenMeta>,
): Promise<{ tokens: Record<string, TokenMeta>; registry: RegistryState }> {
  const registry = await getRegistry(network);
  const idx = indexFor(registry);
  const stock = Object.keys(tokens).filter((a) => idx.byAddress.get(a)?.registryId) as Hex[];
  let uids: Record<string, string | null> = {};
  try {
    uids = stock.length ? await readUids(network, stock) : {};
  } catch {
    uids = Object.fromEntries(stock.map((a) => [a, null]));
  }
  const out: Record<string, TokenMeta> = {};
  for (const [addr, meta] of Object.entries(tokens)) {
    out[addr] = {
      ...meta,
      identity: classifyToken(addr as Hex, { symbol: meta.symbol, name: meta.name, uid: stock.includes(addr as Hex) ? uids[addr] : undefined }, idx),
    };
  }
  return { tokens: out, registry };
}
