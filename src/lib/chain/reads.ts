import "server-only";
import { decodeFunctionResult, encodeFunctionData, hexToString, parseAbi, trim } from "viem";
import { NETWORKS, type NetworkId } from "@/config/chains";
import { rpc, rpcBatch, type RpcRole } from "./rpc";
import { multicallView } from "./multicall";
import { cache, TTL } from "@/lib/server/cache";
import type { EntityKind, Hex, TokenMeta } from "@/lib/reconstruct/types";
import { KNOWN_EVENTS } from "@/lib/decode/signatures";

export interface RpcTx {
  hash: Hex;
  from: Hex;
  to: Hex | null;
  nonce: Hex;
  value: Hex;
  input: Hex;
  gas: Hex;
  type: Hex;
  blockNumber: Hex | null;
  transactionIndex: Hex | null;
}

export interface RpcLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  logIndex: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  transactionIndex: Hex;
}

export interface RpcReceipt {
  status: Hex;
  gasUsed: Hex;
  effectiveGasPrice: Hex;
  gasUsedForL1?: Hex;
  contractAddress: Hex | null;
  logs: RpcLog[];
  blockNumber: Hex;
  blockHash: Hex;
  transactionIndex: Hex;
  transactionHash: Hex;
}

export interface RpcBlock {
  number: Hex;
  hash: Hex;
  timestamp: Hex;
  gasUsed: Hex;
  gasLimit: Hex;
  baseFeePerGas?: Hex;
  miner: Hex;
  parentHash: Hex;
  l1BlockNumber?: Hex;
  transactions: Hex[] | RpcTx[];
}

export const hexToNum = (h: Hex | string | null | undefined) => (h ? Number.parseInt(h, 16) : 0);
export const hexToBigStr = (h: Hex | string | null | undefined) => (h ? BigInt(h).toString() : "0");

/** Fallback-served data is cached under its own keys, so it can never later be presented as primary-sourced. */
const roleKey = (role: RpcRole) => (role === "primary" ? "" : ":fb");

export async function getHead(network: NetworkId, role: RpcRole = "primary"): Promise<number> {
  return cache.wrap(`head:${network}${roleKey(role)}`, TTL.head, async () => hexToNum(await rpc<Hex>(network, "eth_blockNumber", [], role)));
}

export async function getTxAndReceipt(network: NetworkId, hash: Hex) {
  return cache.wrap(`txr:${network}:${hash}`, 0, async () => {
    const [tx, receipt] = await rpcBatch<unknown>(network, [
      { method: "eth_getTransactionByHash", params: [hash] },
      { method: "eth_getTransactionReceipt", params: [hash] },
    ]);
    const out = {
      tx: tx.ok ? (tx.value as RpcTx | null) : null,
      receipt: receipt.ok ? (receipt.value as RpcReceipt | null) : null,
      error: !tx.ok ? tx.error : !receipt.ok ? receipt.error : null,
    };
    // Only cache once mined: mined data is immutable.
    if (out.tx && out.receipt) cache.set(`txr:${network}:${hash}`, out, TTL.immutable);
    return out;
  });
}

export async function getBlock(network: NetworkId, id: number | "latest", full = false, role: RpcRole = "primary"): Promise<RpcBlock | null> {
  const tag = id === "latest" ? "latest" : `0x${id.toString(16)}`;
  const key = `block:${network}:${tag}:${full}${roleKey(role)}`;
  return cache.wrap(key, id === "latest" ? TTL.head : TTL.immutable, () =>
    rpc<RpcBlock | null>(network, "eth_getBlockByNumber", [tag, full], role),
  );
}

export async function getBlockReceipts(network: NetworkId, num: number, role: RpcRole = "primary"): Promise<RpcReceipt[] | null> {
  return cache.wrap(`breceipts:${network}:${num}${roleKey(role)}`, TTL.immutable, () =>
    rpc<RpcReceipt[] | null>(network, "eth_getBlockReceipts", [`0x${num.toString(16)}`], role),
  );
}

/**
 * EIP-7702 delegated accounts carry the 23-byte designator 0xef0100 || address.
 * They are externally owned accounts that execute delegated code, not deployed contracts.
 */
export function classifyCode(code: string | null | undefined): EntityKind {
  if (!code || code === "0x") return "eoa";
  const c = code.toLowerCase();
  if (c.startsWith("0xef0100") && c.length === 2 + 46) return "delegated";
  return "contract";
}

/** Account type from current bytecode. Returns "unknown" when the call fails. */
export async function getAccountKinds(network: NetworkId, addresses: Hex[]): Promise<Record<string, EntityKind>> {
  const out: Record<string, EntityKind> = {};
  const missing: Hex[] = [];
  for (const a of addresses) {
    const hit = cache.get<EntityKind>(`kind:${network}:${a}`);
    if (hit) out[a] = hit;
    else missing.push(a);
  }
  if (missing.length) {
    const res = await rpcBatch<Hex>(
      network,
      missing.map((a) => ({ method: "eth_getCode", params: [a, "latest"] })),
    );
    missing.forEach((a, i) => {
      const r = res[i];
      if (!r.ok) {
        out[a] = "unknown";
        return;
      }
      const kind = classifyCode(r.value);
      out[a] = kind;
      // EOAs can later receive code (deployments to precomputed addresses, EIP-7702), so keep shorter.
      cache.set(`kind:${network}:${a}`, kind, kind === "contract" ? TTL.immutable : 10 * 60_000);
    });
  }
  return out;
}

const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
const bytes32Abi = parseAbi(["function name() view returns (bytes32)", "function symbol() view returns (bytes32)"]);

function decodeStringResult(fn: "name" | "symbol", data: Hex | undefined): string | null {
  if (!data || data === "0x") return null;
  try {
    const v = decodeFunctionResult({ abi: erc20Abi, functionName: fn, data }) as string;
    return v.replace(/\0/g, "").trim().slice(0, 64) || null;
  } catch {
    try {
      const v = decodeFunctionResult({ abi: bytes32Abi, functionName: fn, data }) as Hex;
      return hexToString(trim(v, { dir: "right" })).replace(/\0/g, "").trim().slice(0, 64) || null;
    } catch {
      return null;
    }
  }
}

export async function getTokenMetas(network: NetworkId, tokens: Hex[]): Promise<Record<string, TokenMeta>> {
  const out: Record<string, TokenMeta> = {};
  const missing: Hex[] = [];
  for (const t of tokens) {
    const hit = cache.get<TokenMeta>(`token:${network}:${t}`);
    if (hit) out[t] = hit;
    else missing.push(t);
  }
  if (!missing.length) return out;
  // One Multicall3 request for every token (3 views each) instead of 3 JSON-RPC calls per token.
  const res = await multicallView(
    network,
    missing.flatMap((t) => (["name", "symbol", "decimals"] as const).map((fn) => ({ to: t, data: encodeFunctionData({ abi: erc20Abi, functionName: fn }) }))),
  );
  missing.forEach((t, i) => {
    const [n, s, d] = res.slice(i * 3, i * 3 + 3);
    let decimals: number | null = null;
    if (d.ok && d.value && d.value !== "0x") {
      try {
        const v = Number(decodeFunctionResult({ abi: erc20Abi, functionName: "decimals", data: d.value }));
        decimals = Number.isInteger(v) && v >= 0 && v <= 36 ? v : null;
      } catch {
        decimals = null;
      }
    }
    const meta: TokenMeta = {
      address: t,
      name: n.ok ? decodeStringResult("name", n.value) : null,
      symbol: s.ok ? decodeStringResult("symbol", s.value) : null,
      decimals,
      source: "contract-call",
    };
    out[t] = meta;
    cache.set(`token:${network}:${t}`, meta, TTL.tokenMeta);
  });
  return out;
}

const pairAbi = parseAbi(["function token0() view returns (address)", "function token1() view returns (address)"]);

/** token0/token1 for V2/V3-style pools via eth_call. null when the call fails. */
export async function getPoolTokens(
  network: NetworkId,
  pools: Hex[],
): Promise<Record<string, { token0: Hex; token1: Hex } | null>> {
  const out: Record<string, { token0: Hex; token1: Hex } | null> = {};
  const missing = pools.filter((p) => {
    const hit = cache.get<{ token0: Hex; token1: Hex } | null>(`pool:${network}:${p}`);
    if (hit !== undefined) out[p] = hit;
    return hit === undefined;
  });
  if (!missing.length) return out;
  const res = await rpcBatch<Hex>(
    network,
    missing.flatMap((p) =>
      (["token0", "token1"] as const).map((fn) => ({
        method: "eth_call",
        params: [{ to: p, data: encodeFunctionData({ abi: pairAbi, functionName: fn }) }, "latest"],
      })),
    ),
  );
  missing.forEach((p, i) => {
    const [a, b] = [res[i * 2], res[i * 2 + 1]];
    let v: { token0: Hex; token1: Hex } | null = null;
    try {
      if (a.ok && b.ok) {
        v = {
          token0: (decodeFunctionResult({ abi: pairAbi, functionName: "token0", data: a.value }) as string).toLowerCase() as Hex,
          token1: (decodeFunctionResult({ abi: pairAbi, functionName: "token1", data: b.value }) as string).toLowerCase() as Hex,
        };
      }
    } catch {
      v = null;
    }
    out[p] = v;
    cache.set(`pool:${network}:${p}`, v, TTL.immutable);
  });
  return out;
}

const V4_INIT = KNOWN_EVENTS.find((e) => e.key === "v4.initialize")!.topic0;
/** Max block span for address-filtered eth_getLogs on the public RPC (verified). */
const ADDRESS_LOG_SPAN = 10_000_000;

/**
 * Resolve V4 pool currencies from the PoolManager's Initialize event.
 * Scans history in windows the RPC accepts. Cached permanently per pool id.
 */
export async function getV4PoolCurrencies(
  network: NetworkId,
  poolManager: Hex,
  ids: Hex[],
  head: number,
): Promise<Record<string, { currency0: Hex; currency1: Hex; fee: number; hooks: Hex; initBlock: number; initTx: Hex } | null>> {
  type V = { currency0: Hex; currency1: Hex; fee: number; hooks: Hex; initBlock: number; initTx: Hex } | null;
  const out: Record<string, V> = {};
  const missing = ids.filter((id) => {
    const hit = cache.get<V>(`v4pool:${network}:${poolManager}:${id}`);
    if (hit !== undefined) out[id] = hit;
    return hit === undefined;
  });
  if (!missing.length) return out;
  // Newest windows first, sequentially, stopping as soon as every pool id is found.
  // Most pools are initialised recently, so this is usually 1 to 3 queries instead of 13.
  const found = new Map<string, RpcLog>();
  for (let hi = head; hi >= 0 && found.size < missing.length; hi -= ADDRESS_LOG_SPAN) {
    const lo = Math.max(0, hi - ADDRESS_LOG_SPAN + 1);
    const pending = missing.filter((id) => !found.has(id));
    const logs = await rpc<RpcLog[]>(network, "eth_getLogs", [
      { fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}`, address: poolManager, topics: [V4_INIT, pending] },
    ]);
    for (const l of logs) found.set(l.topics[1].toLowerCase(), l);
  }
  for (const id of missing) {
    const l = found.get(id);
    let v: V = null;
    if (l) {
      const d = l.data.slice(2);
      v = {
        currency0: `0x${l.topics[2].slice(-40)}`.toLowerCase() as Hex,
        currency1: `0x${l.topics[3].slice(-40)}`.toLowerCase() as Hex,
        fee: Number.parseInt(d.slice(0, 64), 16),
        hooks: `0x${d.slice(128 + 24, 192)}`.toLowerCase() as Hex,
        initBlock: hexToNum(l.blockNumber),
        initTx: l.transactionHash,
      };
    }
    out[id] = v;
    // Found: immutable. Not found after a full scan: cache briefly so repeated lookups cannot amplify load.
    cache.set(`v4pool:${network}:${poolManager}:${id}`, v, v ? TTL.immutable : TTL.negative);
  }
  return out;
}

export function nativeSymbol(network: NetworkId) {
  return NETWORKS[network].nativeSymbol;
}
