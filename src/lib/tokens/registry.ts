import "server-only";
import { z } from "zod";
import { NETWORKS, type NetworkId } from "@/config/chains";
import type { Hex } from "@/lib/reconstruct/types";
import { cache } from "@/lib/server/cache";
import { buildIndex, type OfficialIndex, type OfficialToken } from "./identity";
import { CORE_TOKENS, REGISTRY_URL } from "./official";
import snapshot from "./registry-snapshot.json";

/**
 * Robinhood asset registry client.
 * Order of preference: live registry (cached 1h) -> last successful live copy -> bundled dated
 * snapshot. Every official token records which of these it came from, so a snapshot-based
 * verification is never presented as live. Unknown addresses are never promoted to official.
 */
const LIVE_TTL = 60 * 60 * 1000;
const FAILURE_TTL = 5 * 60 * 1000;

const assetSchema = z.object({
  id: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/),
  tokenSymbol: z.string().min(1).max(32),
  tokenName: z.string().max(200),
  deployments: z.array(z.object({ contractAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/), chainId: z.number().int() })).max(50),
  currentMultiplier: z.string().max(80).optional(),
  status: z.string().max(64).optional(),
});
const responseSchema = z.object({ assets: z.array(z.unknown()).max(20_000) });

export interface RegistryState {
  source: "live" | "live-cached" | "snapshot";
  fetchedAt: string | null;
  snapshotDate: string;
  tokens: OfficialToken[];
  /** Entries rejected by validation (never silently trusted). */
  rejected: number;
  error: string | null;
}

/** Parse the registry payload into official tokens for one chain. Invalid entries are dropped and counted. */
export function parseRegistry(payload: unknown, chainId: number, source: OfficialToken["source"]): { tokens: OfficialToken[]; rejected: number } {
  const root = responseSchema.parse(payload);
  const tokens: OfficialToken[] = [];
  let rejected = 0;
  for (const raw of root.assets) {
    const r = assetSchema.safeParse(raw);
    if (!r.success) {
      rejected++;
      continue;
    }
    const a = r.data;
    for (const d of a.deployments) {
      if (d.chainId !== chainId) continue;
      tokens.push({
        address: d.contractAddress.toLowerCase() as Hex,
        symbol: a.tokenSymbol,
        name: a.tokenName,
        kind: "stock-token",
        source,
        registryId: a.id.toLowerCase(),
        status: a.status === "ASSET_STATUS_ACTIVE" ? "active" : a.status === "ASSET_STATUS_INACTIVE" ? "inactive" : null,
        multiplier: a.currentMultiplier || null,
        sourceUrl: REGISTRY_URL,
      });
    }
  }
  return { tokens, rejected };
}

function snapshotTokens(chainId: number): OfficialToken[] {
  const payload = {
    assets: snapshot.assets.map((a) => ({
      id: a.id,
      tokenSymbol: a.symbol,
      tokenName: a.name,
      status: a.status,
      deployments: a.deployments.map((d) => ({ contractAddress: d.address, chainId: d.chainId })),
    })),
  };
  return parseRegistry(payload, chainId, "robinhood-registry-snapshot").tokens;
}

function registryUrl() {
  return process.env.SOLACE_TOKEN_REGISTRY_URL || REGISTRY_URL;
}

let lastGood: { tokens: Map<number, OfficialToken[]>; at: string; raw: unknown } | null = null;

async function fetchLive(): Promise<{ raw: unknown; at: string }> {
  const res = await fetch(registryUrl(), {
    headers: { accept: "application/json", "user-agent": "solace/0.1" },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { raw: await res.json(), at: new Date().toISOString() };
}

export async function getRegistry(network: NetworkId): Promise<RegistryState> {
  const chainId = NETWORKS[network].chainId;
  const core = CORE_TOKENS[network];
  return cache.wrap(`registry:${network}`, 0, async (): Promise<RegistryState> => {
    try {
      const live = await cache.wrap("registry:raw", LIVE_TTL, fetchLive);
      const parsed = parseRegistry(live.raw, chainId, "robinhood-registry");
      lastGood = { tokens: new Map([[chainId, parsed.tokens]]), at: live.at, raw: live.raw };
      const state: RegistryState = { source: "live", fetchedAt: live.at, snapshotDate: snapshot.retrievedAt, tokens: [...core, ...parsed.tokens], rejected: parsed.rejected, error: null };
      cache.set(`registry:${network}`, state, 60_000);
      return state;
    } catch (e) {
      const error = `Official registry unavailable (${e instanceof Error ? e.message : "error"}).`;
      let state: RegistryState;
      if (lastGood) {
        const parsed = parseRegistry(lastGood.raw, chainId, "robinhood-registry");
        state = { source: "live-cached", fetchedAt: lastGood.at, snapshotDate: snapshot.retrievedAt, tokens: [...core, ...parsed.tokens], rejected: parsed.rejected, error };
      } else {
        state = { source: "snapshot", fetchedAt: null, snapshotDate: snapshot.retrievedAt, tokens: [...core, ...snapshotTokens(chainId)], rejected: 0, error };
      }
      cache.set(`registry:${network}`, state, FAILURE_TTL);
      return state;
    }
  });
}

const indexes = new WeakMap<RegistryState, OfficialIndex>();
export function indexFor(state: RegistryState): OfficialIndex {
  let idx = indexes.get(state);
  if (!idx) {
    idx = buildIndex(state.tokens);
    indexes.set(state, idx);
  }
  return idx;
}

/** Test hook. */
export function resetRegistry() {
  lastGood = null;
}
