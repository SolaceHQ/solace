/**
 * Transaction reconstruction engine. Pure: no I/O, fully deterministic,
 * unit-tested against recorded Robinhood Chain data.
 *
 *   analyze(tx, receipt)        -> decoded logs, transfers, and what to fetch next
 *   reconstruct(input)          -> full TxReconstruction with provenance
 */
import { decodeCall, decodeLog, argMap } from "@/lib/decode/logs";
import { formatAmount, MAX_UINT256 } from "@/lib/format/units";
import type {
  AssetTransfer,
  CallInfo,
  DecodedLog,
  Entity,
  EntityKind,
  Evidence,
  ExecutionStep,
  Hex,
  Interpretation,
  NetChange,
  PoolInteraction,
  TokenMeta,
  TokenRegistryInfo,
  TxReconstruction,
} from "./types";
import type { NetworkId } from "@/config/chains";

export const ZERO: Hex = "0x0000000000000000000000000000000000000000";
const MAX_ENTITY_LOOKUPS = 40;

export interface RawTx {
  hash: string;
  from: string;
  to: string | null;
  nonce: string;
  value: string;
  input: string;
  gas: string;
  type: string;
  transactionIndex: string | null;
}

export interface RawReceipt {
  status: string;
  gasUsed: string;
  effectiveGasPrice: string;
  gasUsedForL1?: string;
  contractAddress: string | null;
  logs: { address: string; topics: string[]; data: string; logIndex: string }[];
  blockNumber: string;
  blockHash: string;
}

const lc = (s: string) => s.toLowerCase() as Hex;
const topicAddr = (t: string) => lc(`0x${t.slice(-40)}`);

export interface Analysis {
  logs: DecodedLog[];
  transfers: AssetTransfer[];
  call: CallInfo;
  tokenAddresses: Hex[];
  v2v3Pools: Hex[];
  v4: { poolManager: Hex; ids: Hex[] }[];
  entityAddresses: Hex[];
  entitiesTruncated: boolean;
  /** Log indexes of TransferWithScaledUI events merged into a transfer. */
  scaledLogs: number[];
  /** Log indexes of ERC-1155 TransferBatch events whose ids and values differ in length (not reconstructed). */
  malformedBatches?: number[];
}

/** Internal ETH transfer reported by an indexed-data provider, already filtered to this transaction. */
export interface InternalTransferInput {
  from: string;
  to: string;
  amount: string;
  traceAddress: string | null;
  crossCheck: "confirmed" | "inconclusive" | "not-checked";
}

const traceKey = (t: string | null) => (t ?? "").split("_").map((x) => x.padStart(4, "0")).join("_");

export function analyze(tx: RawTx, receipt: RawReceipt, internal: InternalTransferInput[] = []): Analysis {
  const logs = receipt.logs.map(decodeLog).sort((a, b) => a.index - b.index);
  const transfers: AssetTransfer[] = [];
  const malformedBatches: number[] = [];
  const value = BigInt(tx.value || "0x0");
  const from = lc(tx.from);
  const to = tx.to ? lc(tx.to) : receipt.contractAddress ? lc(receipt.contractAddress) : null;

  if (value > 0n && to && receipt.status === "0x1") {
    transfers.push({
      id: "t:native",
      kind: "native",
      token: null,
      from,
      to,
      amount: value.toString(),
      tokenId: null,
      logIndex: null,
      flag: null,
      scaled: null,
      provenance: "verified",
      internal: null,
    });
  }

  for (const log of logs) {
    if (!log.event) continue;
    const a = argMap(log);
    const mk = (
      kind: AssetTransfer["kind"],
      f: string,
      t: string,
      amount: string,
      tokenId: string | null,
      suffix = "",
    ): AssetTransfer => ({
      id: `t:${log.index}${suffix}`,
      kind,
      token: log.address,
      from: lc(f),
      to: lc(t),
      amount,
      tokenId,
      logIndex: log.index,
      flag: lc(f) === ZERO ? "mint" : lc(t) === ZERO ? "burn" : null,
      scaled: null,
      provenance: "verified",
      internal: null,
    });
    switch (log.event.key) {
      case "erc20.transfer":
        transfers.push(mk("erc20", a.from, a.to, a.value, null));
        break;
      case "erc721.transfer":
        transfers.push(mk("erc721", a.from, a.to, "1", a.tokenId));
        break;
      case "erc1155.transferSingle":
        transfers.push(mk("erc1155", a.from, a.to, a.value, a.id));
        break;
      case "erc1155.transferBatch": {
        const ids = a.ids.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
        const vals = a.values.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
        // The ABI allows mismatched arrays; pairing them would invent amounts, so none are reconstructed.
        if (ids.length !== vals.length) {
          malformedBatches.push(log.index);
          break;
        }
        ids.forEach((id, i) => transfers.push(mk("erc1155", a.from, a.to, vals[i], id, `.${i}`)));
        break;
      }
    }
  }

  // Internal ETH (reported by a provider). Reverted transactions move nothing, so none are kept.
  if (receipt.status === "0x1") {
    [...internal]
      .filter((t) => BigInt(t.amount) > 0n)
      .sort((a, b) => traceKey(a.traceAddress).localeCompare(traceKey(b.traceAddress)))
      .forEach((t, i) =>
        transfers.push({
          id: `t:int:${t.traceAddress ?? i}`,
          kind: "native",
          token: null,
          from: lc(t.from),
          to: lc(t.to),
          amount: t.amount,
          tokenId: null,
          logIndex: null,
          flag: null,
          scaled: null,
          provenance: t.crossCheck === "confirmed" ? "verified" : "indexed",
          internal: { source: "alchemy", traceAddress: t.traceAddress, crossCheck: t.crossCheck },
        }),
      );
  }

  // Pair ERC-8056 TransferWithScaledUI events with the standard Transfer they annotate:
  // same token contract, same from/to, same raw value, emitted earlier in the same transaction.
  const scaledLogs = new Set<number>();
  for (const log of logs) {
    if (log.event?.key !== "stock.transferScaledUI") continue;
    const a = argMap(log);
    const match = [...transfers]
      .reverse()
      .find(
        (t) =>
          t.kind === "erc20" &&
          t.scaled === null &&
          t.token === log.address &&
          t.logIndex !== null &&
          t.logIndex < log.index &&
          t.from === lc(a.from) &&
          t.to === lc(a.to) &&
          t.amount === a.value,
      );
    if (match) {
      match.scaled = { amount: a.scaledValue, logIndex: log.index };
      scaledLogs.add(log.index);
    }
  }

  const tokenSet = new Set<Hex>();
  for (const t of transfers) if (t.token && t.kind === "erc20") tokenSet.add(t.token);
  for (const t of transfers) if (t.token && t.kind !== "erc20") tokenSet.add(t.token);
  for (const l of logs) {
    if (l.event?.key === "erc20.approval" || l.event?.family === "weth") tokenSet.add(l.address);
  }

  const v2v3 = new Set<Hex>();
  const v4 = new Map<Hex, Set<Hex>>();
  for (const l of logs) {
    if (l.event?.key === "v2.swap" || l.event?.key === "v3.swap") v2v3.add(l.address);
    if (l.event?.key === "v4.swap" || l.event?.key === "v4.modifyLiquidity") {
      const set = v4.get(l.address) ?? new Set<Hex>();
      set.add(l.topics[1]);
      v4.set(l.address, set);
    }
  }

  // Entities: ordered by importance so truncation drops the least relevant.
  const ordered: Hex[] = [];
  const push = (a: Hex | null) => {
    if (a && a !== ZERO && !ordered.includes(a)) ordered.push(a);
  };
  push(from);
  push(to);
  for (const p of v2v3) push(p);
  for (const p of v4.keys()) push(p);
  for (const t of transfers) {
    push(t.from);
    push(t.to);
  }
  for (const t of tokenSet) push(t);
  for (const l of logs) push(l.address);
  for (const l of logs) {
    if (l.event?.key === "erc20.approval") push(topicAddr(l.topics[2]));
  }

  return {
    logs,
    transfers,
    call: tx.to ? decodeCall(tx.input) : { selector: null, inputSize: (tx.input.length - 2) / 2, match: null, args: [], provenance: "unavailable" },
    tokenAddresses: [...tokenSet],
    v2v3Pools: [...v2v3],
    v4: [...v4.entries()].map(([poolManager, ids]) => ({ poolManager, ids: [...ids] })),
    entityAddresses: ordered.slice(0, MAX_ENTITY_LOOKUPS),
    entitiesTruncated: ordered.length > MAX_ENTITY_LOOKUPS,
    scaledLogs: [...scaledLogs],
    malformedBatches,
  };
}

export interface V4PoolInfo {
  currency0: Hex;
  currency1: Hex;
  fee: number;
  hooks: Hex;
  initBlock: number;
  initTx: Hex;
}

export interface ReconstructInput {
  network: NetworkId;
  chainId: number;
  nativeSymbol: string;
  tx: RawTx;
  receipt: RawReceipt;
  blockTimestamp: number;
  head: number;
  analysis: Analysis;
  kinds: Record<string, EntityKind>;
  tokens: Record<string, TokenMeta>;
  poolTokens: Record<string, { token0: Hex; token1: Hex } | null>;
  v4Pools: Record<string, V4PoolInfo | null>;
  v4LookupFailed: boolean;
  tokenRegistry?: TokenRegistryInfo | null;
  sources?: TxReconstruction["sources"];
  rpcHost: string;
  fetchedAt: string;
}

function netChanges(transfers: AssetTransfer[]): NetChange[] {
  const m = new Map<string, NetChange & { d: bigint }>();
  const bump = (addr: Hex, t: AssetTransfer, d: bigint) => {
    if (addr === ZERO) return;
    const key = `${addr}|${t.token ?? "native"}|${t.kind === "erc20" || t.kind === "native" ? "" : t.tokenId}`;
    const cur = m.get(key) ?? {
      address: addr,
      token: t.token,
      kind: t.kind,
      tokenId: t.kind === "erc20" || t.kind === "native" ? null : t.tokenId,
      delta: "0",
      provenance: "derived" as const,
      d: 0n,
    };
    cur.d += d;
    m.set(key, cur);
  };
  for (const t of transfers) {
    const amt = BigInt(t.amount);
    bump(t.from, t, -amt);
    bump(t.to, t, amt);
  }
  return [...m.values()]
    .filter((c) => c.d !== 0n)
    .map(({ d, ...c }) => ({ ...c, delta: d.toString() }));
}

const abs = (s: string) => (s.startsWith("-") ? s.slice(1) : s);

type Leg = { token: Hex | null; amount: string };

/**
 * Direction of a V2-style swap from its event amounts. Only the unambiguous
 * one-token-in, other-token-out shape is resolved; flash swaps and dual-sided
 * amounts are left unresolved instead of guessed.
 */
export function v2Legs(a: Record<string, string>, token0: Hex, token1: Hex): { in: Leg; out: Leg } | null {
  const in0 = BigInt(a.amount0In), in1 = BigInt(a.amount1In), out0 = BigInt(a.amount0Out), out1 = BigInt(a.amount1Out);
  if (in0 > 0n && in1 === 0n && out0 === 0n && out1 > 0n) return { in: { token: token0, amount: in0.toString() }, out: { token: token1, amount: out1.toString() } };
  if (in1 > 0n && in0 === 0n && out1 === 0n && out0 > 0n) return { in: { token: token1, amount: in1.toString() }, out: { token: token0, amount: out0.toString() } };
  return null;
}

/** V3 amounts are pool deltas: positive = received by the pool. */
export function v3Legs(a: Record<string, string>, token0: Hex, token1: Hex): { in: Leg; out: Leg } | null {
  const n0 = a.amount0.startsWith("-"), n1 = a.amount1.startsWith("-");
  if (!n0 && n1 && a.amount0 !== "0") return { in: { token: token0, amount: a.amount0 }, out: { token: token1, amount: abs(a.amount1) } };
  if (!n1 && n0 && a.amount1 !== "0") return { in: { token: token1, amount: a.amount1 }, out: { token: token0, amount: abs(a.amount0) } };
  return null;
}

/**
 * V4 amounts are from the swapper's perspective: negative = paid into the pool.
 * Verified on mainnet tx 0x2ca9cf54…: the negative leg matches the transfer into the PoolManager.
 * address(0) currency is native ETH.
 */
export function v4Legs(a: Record<string, string>, currency0: Hex, currency1: Hex): { in: Leg; out: Leg } | null {
  const c0 = currency0 === ZERO ? null : currency0;
  const c1 = currency1 === ZERO ? null : currency1;
  const n0 = a.amount0.startsWith("-"), n1 = a.amount1.startsWith("-");
  if (n0 && !n1 && a.amount1 !== "0") return { in: { token: c0, amount: abs(a.amount0) }, out: { token: c1, amount: a.amount1 } };
  if (n1 && !n0 && a.amount0 !== "0") return { in: { token: c1, amount: abs(a.amount1) }, out: { token: c0, amount: a.amount0 } };
  return null;
}

const SWAP_KEYS = new Set(["v2.swap", "v3.swap", "v4.swap"]);

/**
 * How resolved swaps (in log order) relate, from their legs only:
 *  - "chain":    each swap's input token is the previous swap's output token (a multi-hop route;
 *                amounts may differ, e.g. fee-on-transfer tokens), or a single swap;
 *  - "split":    every swap has the same input and the same output token (one trade split across pools);
 *  - "separate": anything else (independent swaps in one transaction).
 */
export function routeShape(
  pools: Pick<PoolInteraction, "tokenIn" | "tokenOut">[],
  isWrappedNative: (token: Hex) => "official" | "labelled" | null = () => null,
): "chain" | "split" | "separate" {
  if (pools.length <= 1) return "chain";
  const [a] = pools;
  if (pools.every((p) => p.tokenIn!.token === a.tokenIn!.token && p.tokenOut!.token === a.tokenOut!.token)) return "split";
  if (pools.every((p, i) => i === 0 || hopLink(pools[i - 1].tokenOut!, p.tokenIn!, isWrappedNative) !== null)) return "chain";
  return "separate";
}

/**
 * Whether one hop's output feeds the next hop's input: the same token, or native ETH on one side and
 * wrapped ETH on the other (the router wrapped or unwrapped between hops, which emits no event the RPC
 * shows). That wrap link needs the official WETH, or a WETH-labelled token with exactly the same amount.
 */
function hopLink(out: { token: Hex | null; amount: string }, next: { token: Hex | null; amount: string }, isWrappedNative: (t: Hex) => "official" | "labelled" | null): "same" | "wrap" | null {
  if (out.token === next.token) return "same";
  const wrapped = out.token === null ? next.token : next.token === null ? out.token : null;
  if (!wrapped || (out.token !== null && next.token !== null)) return null;
  const w = isWrappedNative(wrapped);
  return w === "official" || (w === "labelled" && out.amount === next.amount) ? "wrap" : null;
}

export function buildPools(input: Pick<ReconstructInput, "poolTokens" | "v4Pools" | "v4LookupFailed">, logs: DecodedLog[], transfers: AssetTransfer[]): PoolInteraction[] {
  const pools: PoolInteraction[] = [];
  const erc20 = transfers.filter((t) => t.kind === "erc20");
  const internalEth = transfers.filter((t) => t.internal);
  const usedInternal = new Set<string>();
  const swaps = logs.filter((l) => l.event && SWAP_KEYS.has(l.event.key));
  const windowKeyOf = (l: DecodedLog) => `${l.address}|${l.event!.key === "v4.swap" ? l.topics[1] : ""}`;

  swaps.forEach((log, i) => {
    const key = log.event!.key;
    const a = argMap(log);
    const protocol = key === "v2.swap" ? "uniswap-v2" : key === "v3.swap" ? "uniswap-v3" : "uniswap-v4";
    const pool = log.address;
    const poolId = key === "v4.swap" ? log.topics[1] : null;
    const wk = windowKeyOf(log);
    // Correlation window is bounded by the previous and next swap on the same pool (and pool id for V4).
    const prev = [...swaps.slice(0, i)].reverse().find((l) => windowKeyOf(l) === wk)?.index ?? -1;
    const next = swaps.slice(i + 1).find((l) => windowKeyOf(l) === wk)?.index ?? Number.POSITIVE_INFINITY;

    let legs: { in: Leg; out: Leg } | null = null;
    const ev: Evidence = { kind: "log", ref: `log:${log.index}`, note: `${log.event!.label} event` };
    const pairEvidence: Evidence[] = [];
    let pairKnown = false;

    if (protocol === "uniswap-v4") {
      const info = input.v4Pools[poolId!];
      if (info) {
        pairKnown = true;
        pairEvidence.push({ kind: "log", ref: `tx:${info.initTx}`, note: `Pool currencies from Initialize event at block ${info.initBlock}` });
        legs = v4Legs(a, info.currency0, info.currency1);
      }
    } else {
      const pt = input.poolTokens[pool];
      if (pt) {
        pairKnown = true;
        pairEvidence.push({ kind: "call", ref: `call:${pool}.token0/token1`, note: "Pool token pair read via eth_call" });
        legs = protocol === "uniswap-v3" ? v3Legs(a, pt.token0, pt.token1) : v2Legs(a, pt.token0, pt.token1);
      }
    }

    // V2/V3 pools transfer before emitting Swap; V4 settles after the swap.
    const inWindow = (t: AssetTransfer) =>
      t.logIndex !== null && (protocol === "uniswap-v4" ? t.logIndex > prev && t.logIndex < next : t.logIndex > prev && t.logIndex < log.index);
    const matchLeg = (leg: Leg | undefined, dir: "in" | "out") =>
      !leg || !leg.token
        ? null
        : (erc20.find((t) => inWindow(t) && t.token === leg.token && t.amount === leg.amount && (dir === "in" ? t.to === pool : t.from === pool)) ?? null);
    // Native ETH legs have no log; match them to an internal transfer reported by a provider, if any.
    const matchNative = (leg: Leg | undefined, dir: "in" | "out") =>
      !leg || leg.token !== null
        ? null
        : (internalEth.find((t) => !usedInternal.has(t.id) && t.amount === leg.amount && (dir === "in" ? t.to === pool : t.from === pool)) ?? null);
    const tin = matchLeg(legs?.in, "in");
    const tout = matchLeg(legs?.out, "out");
    const nin = matchNative(legs?.in, "in");
    const nout = matchNative(legs?.out, "out");
    if (nin) usedInternal.add(nin.id);
    if (nout) usedInternal.add(nout.id);

    let confidence: PoolInteraction["confidence"] = "low";
    let rationale: string;
    if (legs) {
      const nativeLegs = (legs.in.token === null ? 1 : 0) + (legs.out.token === null ? 1 : 0);
      const tokenLegs = 2 - nativeLegs;
      const matched = (tin ? 1 : 0) + (tout ? 1 : 0);
      if (matched === tokenLegs && nativeLegs === 0) {
        confidence = "high";
        rationale = "Swap event amounts, the pool's token pair, and token transfer logs all agree.";
      } else if (matched === tokenLegs && (nin || nout)) {
        const confirmed = [nin, nout].filter(Boolean).every((t) => t!.internal?.crossCheck === "confirmed");
        confidence = "medium";
        rationale = confirmed
          ? "Token leg matches a transfer log, and the ETH leg matches an internal transfer reported by Alchemy and confirmed by archive balance changes. Confidence stays medium because the leg itself is not emitted as an event."
          : "Token leg matches a transfer log, and the ETH leg matches an internal transfer reported by Alchemy (third-party index, not independently confirmed).";
      } else if (matched === tokenLegs) {
        confidence = "medium";
        rationale = "Token leg matches a transfer log, but the ETH leg settles natively. Internal ETH transfers are not observable on this RPC, so that leg rests on the swap event alone.";
      } else if (matched > 0) {
        confidence = "medium";
        rationale = "Swap event and pool token pair agree; one leg has no exactly matching transfer log (fee-on-transfer token, native settlement, or routing through another contract).";
      } else {
        confidence = "medium";
        rationale = "Derived from the swap event and the pool's token pair. No exactly matching transfer logs were found.";
      }
    } else if (!pairKnown) {
      rationale =
        protocol === "uniswap-v4" && input.v4LookupFailed
          ? "Pool currencies could not be resolved (RPC lookup failed). Direction is unknown."
          : "Pool token pair could not be read. Direction is unknown.";
    } else {
      rationale = protocol === "uniswap-v2"
        ? "Non-standard V2 swap amounts (flash swap or both sides in or out). Direction is not inferred."
        : "Swap event amounts do not describe a simple one-in, one-out exchange.";
    }

    const legEvidence = (t: AssetTransfer | null): Evidence[] =>
      t
        ? [
            ev,
            ...pairEvidence,
            t.internal
              ? { kind: "transfer" as const, ref: `internal:${t.id}`, note: `Matching internal ETH transfer (Alchemy${t.internal.crossCheck === "confirmed" ? ", confirmed by archive balances" : ""})` }
              : { kind: "transfer" as const, ref: `log:${t.logIndex}`, note: "Matching transfer log" },
          ]
        : [ev, ...pairEvidence];

    pools.push({
      id: `pool:${log.index}`,
      pool,
      protocol,
      swapLogIndex: log.index,
      poolId,
      tokenIn: legs ? { ...legs.in, evidence: legEvidence(tin ?? nin) } : null,
      tokenOut: legs ? { ...legs.out, evidence: legEvidence(tout ?? nout) } : null,
      provenance: "inferred",
      confidence,
      rationale,
    });
  });
  return pools;
}

export function reconstruct(input: ReconstructInput): TxReconstruction {
  const { tx, receipt, analysis, tokens, nativeSymbol } = input;
  const { logs, transfers, call } = analysis;
  const from = lc(tx.from);
  const to = tx.to ? lc(tx.to) : null;
  const created = receipt.contractAddress ? lc(receipt.contractAddress) : null;
  const success = receipt.status === "0x1";
  const blockNumber = Number.parseInt(receipt.blockNumber, 16);

  const fmt = (token: Hex | null, amount: string) => {
    if (token === null) return `${formatAmount(amount, 18)} ${nativeSymbol}`;
    const m = tokens[token];
    return `${formatAmount(amount, m?.decimals ?? null)} ${m?.symbol ?? shortAddr(token)}`;
  };

  const nets = netChanges(transfers);
  const pools = buildPools(input, logs, transfers);

  // ---------- entities ----------
  const roles = new Map<Hex, Set<string>>();
  const addRole = (a: Hex | null, r: string) => {
    if (!a || a === ZERO) return;
    const s = roles.get(a) ?? new Set<string>();
    s.add(r);
    roles.set(a, s);
  };
  addRole(from, "Transaction sender");
  if (to) addRole(to, input.kinds[to] === "eoa" ? "Recipient" : "Called contract");
  if (created) addRole(created, "Created contract");
  for (const p of pools) addRole(p.pool, p.protocol === "uniswap-v4" ? "Pool manager" : "Liquidity pool");
  for (const t of analysis.tokenAddresses) addRole(t, "Token contract");
  for (const t of transfers) {
    if (t.kind === "native") continue;
    addRole(t.from, "Asset sender");
    addRole(t.to, "Asset recipient");
  }
  for (const l of logs) addRole(l.address, "Event emitter");
  for (const l of logs) if (l.event?.key === "erc20.approval") addRole(topicAddr(l.topics[2]), "Approved spender");

  const transferCount = new Map<Hex, number>();
  for (const t of transfers) {
    transferCount.set(t.from, (transferCount.get(t.from) ?? 0) + 1);
    transferCount.set(t.to, (transferCount.get(t.to) ?? 0) + 1);
  }
  const entities: Entity[] = [...roles.entries()].map(([address, r]) => {
    const kind = input.kinds[address];
    return {
      address,
      kind: kind ?? "unknown",
      kindProvenance: kind && kind !== "unknown" ? "verified" : "unavailable",
      roles: [...r],
      token: tokens[address] ?? null,
      transferCount: transferCount.get(address) ?? 0,
    };
  });

  // ---------- execution steps ----------
  const steps: ExecutionStep[] = [];
  let seq = 0;
  const step = (s: Omit<ExecutionStep, "seq">) => steps.push({ seq: seq++, ...s });

  step({
    kind: "origin",
    title: "Transaction submitted",
    detail: `Signed by ${from} with nonce ${Number.parseInt(tx.nonce, 16)}${BigInt(tx.value) > 0n ? `, attaching ${fmt(null, BigInt(tx.value).toString())}` : ""}.`,
    address: from,
    logIndex: null,
    provenance: "verified",
    transferIds: BigInt(tx.value) > 0n && success ? ["t:native"] : [],
  });
  if (created) {
    step({
      kind: "call",
      title: "Contract deployment",
      detail: `Deployment created contract ${created}.`,
      address: created,
      logIndex: null,
      provenance: "verified",
      transferIds: [],
    });
  } else if (to) {
    step({
      kind: "call",
      title: call.match ? `Call: ${call.match.name}()` : call.selector ? `Call selector ${call.selector}` : "Plain value transfer",
      detail: call.match
        ? `${call.match.label}. Selector ${call.selector} matches ${call.match.signature}.`
        : call.selector
          ? `Selector ${call.selector} is not in Solace's signature registry. Calldata is ${call.inputSize} bytes.`
          : `No calldata. Value sent directly to ${to}.`,
      address: to,
      logIndex: null,
      provenance: call.match ? "inferred" : "verified",
      confidence: call.match ? "high" : undefined,
      transferIds: [],
    });
  }

  const transferByLog = new Map<number, AssetTransfer[]>();
  for (const t of transfers) {
    if (t.logIndex === null) continue;
    const list = transferByLog.get(t.logIndex) ?? [];
    list.push(t);
    transferByLog.set(t.logIndex, list);
  }
  const poolByLog = new Map(pools.map((p) => [p.swapLogIndex, p]));

  const scaledSet = new Set(analysis.scaledLogs);
  for (const log of logs) {
    // TransferWithScaledUI events are merged into the Transfer step they annotate.
    if (scaledSet.has(log.index)) continue;
    const tlist = transferByLog.get(log.index);
    const pool = poolByLog.get(log.index);
    if (tlist?.length) {
      const t = tlist[0];
      const what =
        t.kind === "erc721"
          ? `NFT #${t.tokenId} of ${tokens[t.token!]?.symbol ?? shortAddr(t.token!)}`
          : t.kind === "erc1155"
            ? `${tlist.length > 1 ? `${tlist.length} token ids` : `${t.amount} × id ${t.tokenId}`} of ${shortAddr(t.token!)}`
            : fmt(t.token, t.amount);
      const verb = t.flag === "mint" ? "Minted" : t.flag === "burn" ? "Burned" : "Transferred";
      step({
        kind: "transfer",
        title: `${verb} ${what}`,
        detail:
          (t.flag === "mint"
            ? `To ${t.to}`
            : t.flag === "burn"
              ? `From ${t.from}`
              : `${t.from} → ${t.to}`) +
          (t.scaled
            ? `. Stock token (ERC-8056): ${formatAmount(t.scaled.amount, tokens[t.token!]?.decimals ?? null)} shares at the current UI multiplier, from TransferWithScaledUI log ${t.scaled.logIndex}.`
            : ""),
        address: log.address,
        logIndex: log.index,
        provenance: "verified",
        transferIds: tlist.map((x) => x.id),
      });
    } else if (pool) {
      step({
        kind: "swap",
        title:
          pool.tokenIn && pool.tokenOut
            ? `Swap ${fmt(pool.tokenIn.token, pool.tokenIn.amount)} → ${fmt(pool.tokenOut.token, pool.tokenOut.amount)}`
            : `${log.event!.label}`,
        detail: `${protocolName(pool.protocol)} pool ${pool.poolId ? `id ${shortAddr(pool.poolId)} in ` : ""}${pool.pool}. ${pool.rationale}`,
        address: log.address,
        logIndex: log.index,
        provenance: "inferred",
        confidence: pool.confidence,
        transferIds: [],
      });
    } else if (log.event) {
      const notWrap = log.event.family === "weth" && !wrapEmitter(log.address, tokens, input.kinds);
      step({
        kind: "event",
        title: notWrap ? `${log.event.name} event (WETH9 signature)` : log.event.label,
        detail: describeEvent(log, tokens, fmt, input.kinds),
        address: log.address,
        logIndex: log.index,
        provenance: "verified",
        transferIds: [],
      });
    } else {
      step({
        kind: "event",
        title: log.identified ? `${log.identified.split("(")[0]} (signature match)` : "Unrecognised event",
        detail: log.identified
          ? `Identified as ${log.identified} by topic0 in a public signature database. Arguments are not decoded because the parameter layout is unverified.`
          : log.topics[0]
            ? `topic0 ${log.topics[0]}`
            : "Anonymous event (no topics)",
        address: log.address,
        logIndex: log.index,
        provenance: "verified",
        transferIds: [],
      });
    }
  }

  step({
    kind: "outcome",
    title: success ? "Execution succeeded" : "Execution reverted",
    detail: success
      ? `Included in block ${blockNumber} at position ${Number.parseInt(tx.transactionIndex ?? "0x0", 16)} with ${logs.length} event log${logs.length === 1 ? "" : "s"}.`
      : "The transaction reverted. All state changes, including token transfers, were rolled back. The fee was still charged.",
    address: null,
    logIndex: null,
    provenance: "verified",
    transferIds: [],
  });
  const feeWei = (BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)).toString();
  step({
    kind: "fee",
    title: `Fee paid: ${fmt(null, feeWei)}`,
    detail: `${BigInt(receipt.gasUsed).toString()} gas × ${BigInt(receipt.effectiveGasPrice).toString()} wei effective gas price.`,
    address: from,
    logIndex: null,
    provenance: "derived",
    transferIds: [],
  });

  // ---------- interpretations ----------
  const interpretations = interpret(input, { from, to, created, success, nets, pools, logs, transfers, fmt });

  // ---------- limitations ----------
  const limitations = [
    input.sources?.internalTransfers.status === "included"
      ? "Internal calls are not visible (no tracing on Robinhood Chain at $0). Internal ETH transfers come from Alchemy's Transfers API, a third-party index; they are marked Indexed unless archive balance changes confirm them."
      : "Internal calls and internal ETH transfers are not visible: the Robinhood Chain public RPC does not expose debug_* or trace_* methods. Asset flows are reconstructed from event logs and the top-level transaction value.",
    "Token names, symbols and decimals are self-reported by each token contract. Official status is decided only by contract address against Robinhood's published token list and asset registry.",
    "Account type (wallet vs contract) reflects current bytecode, not bytecode at the time of this transaction.",
  ];
  const identifiedOnly = logs.filter((l) => !l.event && l.identified).length;
  const unknown = logs.filter((l) => !l.event && !l.identified).length;
  if (identifiedOnly) limitations.push(`${identifiedOnly} event log${identifiedOnly === 1 ? " is" : "s are"} identified by name only; their arguments are not decoded.`);
  if (unknown) limitations.push(`${unknown} event log${unknown === 1 ? " is" : "s are"} not recognised and shown raw.`);
  if (transfers.some((t) => t.scaled)) limitations.push("Stock token share amounts (ERC-8056 scaled UI) reflect the multiplier at the time of the transfer event. Net balance changes use raw token units.");
  if (analysis.entitiesTruncated) limitations.push(`Account type lookups were limited to the first ${MAX_ENTITY_LOOKUPS} entities.`);
  if (input.tokenRegistry?.source === "snapshot")
    limitations.push(`Robinhood's asset registry could not be reached; official stock token status uses the bundled registry snapshot from ${input.tokenRegistry.snapshotDate}. Tokens listed after that date show as unverified.`);
  if (input.v4LookupFailed) limitations.push("V4 pool currencies could not be resolved because the Initialize event lookup failed.");
  if (analysis.malformedBatches?.length)
    limitations.push(
      `${analysis.malformedBatches.length} ERC-1155 batch transfer event${analysis.malformedBatches.length === 1 ? " lists" : "s list"} a different number of token ids and amounts (log ${analysis.malformedBatches.join(", ")}). Their movements are not reconstructed, because pairing them would invent amounts.`,
    );

  return {
    schema: "solace.tx.v1",
    network: input.network,
    chainId: input.chainId,
    hash: lc(tx.hash),
    status: success ? "success" : "reverted",
    block: { number: blockNumber, hash: lc(receipt.blockHash), timestamp: input.blockTimestamp },
    position: Number.parseInt(tx.transactionIndex ?? "0x0", 16),
    from,
    to,
    contractCreated: created,
    nonce: Number.parseInt(tx.nonce, 16),
    value: BigInt(tx.value).toString(),
    type: Number.parseInt(tx.type || "0x0", 16),
    fee: {
      gasUsed: BigInt(receipt.gasUsed).toString(),
      gasLimit: BigInt(tx.gas).toString(),
      effectiveGasPrice: BigInt(receipt.effectiveGasPrice).toString(),
      feeWei,
      l1GasUsed: receipt.gasUsedForL1 ? BigInt(receipt.gasUsedForL1).toString() : null,
    },
    call,
    logs,
    transfers,
    netChanges: nets,
    pools,
    entities,
    tokens,
    steps,
    interpretations,
    limitations,
    tokenRegistry: input.tokenRegistry ?? null,
    sources: input.sources ?? null,
    source: {
      rpcHost: input.rpcHost,
      fetchedAt: input.fetchedAt,
      confirmations: Math.max(0, input.head - blockNumber),
    },
  };
}

/**
 * Whether a WETH9-style Deposit/Withdrawal means wrapping native ETH. Any contract can emit those
 * events (seen on mainnet from an EIP-7702 delegated wallet, tx 0x2c1cd865...), so they count as a
 * wrap only when the emitter is the official token, or a contract that reports token metadata.
 */
export function wrapEmitter(addr: Hex, tokens: Record<string, TokenMeta>, kinds: Record<string, EntityKind>): "official" | "token" | null {
  const m = tokens[addr];
  if (m?.identity?.status === "official") return "official";
  const kind = kinds[addr];
  if (kind === "eoa" || kind === "delegated") return null;
  return m && m.symbol !== null && m.decimals !== null ? "token" : null;
}

const KIND_TEXT: Record<string, string> = { eoa: "an account without code", delegated: "an EIP-7702 delegated wallet", contract: "a contract", unknown: "an account of unknown type" };

function protocolName(p: PoolInteraction["protocol"]) {
  return p === "uniswap-v2" ? "V2-style" : p === "uniswap-v3" ? "V3-style" : "V4-style";
}

export function shortAddr(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

function describeEvent(log: DecodedLog, tokens: Record<string, TokenMeta>, fmt: (t: Hex | null, a: string) => string, kinds: Record<string, EntityKind>): string {
  const a = argMap(log);
  if ((log.event?.key === "weth.deposit" || log.event?.key === "weth.withdrawal") && !wrapEmitter(log.address, tokens, kinds)) {
    const who = log.event.key === "weth.deposit" ? a.dst : a.src;
    return `${log.event.name}(${who}, ${a.wad}) uses the WETH9 event signature, but it was emitted by ${log.address}, ${KIND_TEXT[kinds[log.address] ?? "unknown"]} that is not a recognised token contract. It is not interpreted as wrapping or unwrapping ETH.`;
  }
  switch (log.event?.key) {
    case "erc20.approval":
      return `${a.owner} approved ${a.spender} to spend ${a.value === MAX_UINT256 ? `unlimited ${tokens[log.address]?.symbol ?? "tokens"}` : fmt(log.address, a.value)}.`;
    case "erc721.approval":
      return `${a.owner} approved ${a.approved} for token #${a.tokenId}.`;
    case "erc721.approvalForAll":
      return `${a.owner} ${a.approved === "true" ? "granted" : "revoked"} operator rights for ${a.operator}.`;
    case "weth.deposit":
      return `${fmt(log.address, a.wad)} credited to ${a.dst} for deposited native ETH.`;
    case "weth.withdrawal":
      return `${fmt(log.address, a.wad)} redeemed by ${a.src} for native ETH.`;
    case "v2.sync":
      return `Pool reserves updated to ${a.reserve0} / ${a.reserve1} (raw).`;
    case "own.transferred":
      return `Ownership moved from ${a.previousOwner} to ${a.newOwner}.`;
    case "proxy.upgraded":
      return `Proxy implementation set to ${a.implementation}.`;
    default:
      return log.args.map((x) => `${x.name}=${x.value.length > 70 ? `${x.value.slice(0, 66)}…` : x.value}`).join(", ");
  }
}

function interpret(
  input: ReconstructInput,
  ctx: {
    from: Hex;
    to: Hex | null;
    created: Hex | null;
    success: boolean;
    nets: NetChange[];
    pools: PoolInteraction[];
    logs: DecodedLog[];
    transfers: AssetTransfer[];
    fmt: (t: Hex | null, a: string) => string;
  },
): Interpretation[] {
  const { from, to, created, success, nets, pools, logs, transfers, fmt } = ctx;
  const out: Interpretation[] = [];
  let n = 0;
  const add = (i: Omit<Interpretation, "id">) => out.push({ id: `i:${n++}`, ...i });

  if (!success) {
    add({
      type: "failed-execution",
      summary: "Transaction reverted",
      confidence: "high",
      rationale: "Receipt status is 0 (failure). No state changes persisted. Revert reason requires call tracing, which the public RPC does not provide.",
      evidence: [{ kind: "receipt", ref: "receipt.status", note: "status = 0x0" }],
    });
    return out;
  }

  // Token identity warnings: tokens in this transaction that imitate official Robinhood Chain tokens.
  const involved = new Set<string>([...transfers.flatMap((t) => (t.token ? [t.token] : [])), ...logs.filter((l) => l.event?.key === "erc20.approval").map((l) => l.address)]);
  for (const addr of involved) {
    const id = input.tokens[addr]?.identity;
    if (id?.status !== "impersonation-risk" || !id.risk || id.risk.level === "notice") continue;
    const m = id.risk.matches[0];
    add({
      type: "token-warning",
      summary: `Token ${shortAddr(addr)} ${m ? `imitates official ${m.official.symbol}` : "uses Robinhood branding"}: not an official Robinhood Chain token`,
      confidence: id.risk.level === "high" ? "high" : "medium",
      rationale: `${id.risk.summary}${m ? ` The official ${m.official.symbol} contract is ${m.official.address}.` : ""}`,
      evidence: [
        { kind: "call", ref: `call:${addr}.symbol/name`, note: "Self-reported symbol and name read on-chain" },
        { kind: "call", ref: "registry", note: "Address absent from Robinhood's official token list and asset registry" },
      ],
    });
  }

  if (created) {
    add({
      type: "contract-deployment",
      summary: `Deployed contract ${created}`,
      confidence: "high",
      rationale: "Transaction has no recipient and the receipt reports a created contract address.",
      evidence: [{ kind: "receipt", ref: "receipt.contractAddress", note: created }],
    });
  }

  // Swaps
  const resolved = pools.filter((p) => p.tokenIn && p.tokenOut);
  if (resolved.length) {
    // Actor: the sender, or the called contract when the sender's own balances did not move
    // (common for smart-wallet and bot executors).
    const fungible = (a: Hex | null) => nets.filter((c) => c.address === a && (c.kind === "erc20" || c.kind === "native"));
    const senderMoved = fungible(from).length > 0;
    const actor = senderMoved || !to ? from : to;
    const actorLabel = actor === from ? "Sender" : `Called contract ${shortAddr(actor)}`;
    const senderNet = fungible(actor);
    const spent = senderNet.filter((c) => c.delta.startsWith("-"));
    const got = senderNet.filter((c) => !c.delta.startsWith("-"));
    const evidence: Evidence[] = resolved.map((p) => ({ kind: "log", ref: `log:${p.swapLogIndex}`, note: `Swap in ${p.pool}` }));
    const minConf = resolved.some((p) => p.confidence === "low")
      ? "low"
      : resolved.some((p) => p.confidence === "medium")
        ? "medium"
        : "high";
    const first = resolved[0];
    const last = resolved[resolved.length - 1];
    const sym = (t: Hex | null) => (t === null ? input.nativeSymbol : (input.tokens[t]?.symbol ?? shortAddr(t)));
    // Route shape from the legs themselves, never assumed: a chain feeds each output into the next
    // input; a split sends the same pair through several pools in parallel; anything else is
    // separate swaps. (Regression: two parallel WETH->USDG pools were shown as "WETH -> USDG -> USDG".)
    const isWrappedNative = (t: Hex): "official" | "labelled" | null => {
      const m = input.tokens[t];
      if (m?.symbol !== "WETH") return null;
      return m.identity?.status === "official" ? "official" : "labelled";
    };
    const shape = routeShape(resolved, isWrappedNative);
    const wrapHops = shape === "chain" ? resolved.filter((p, i) => i > 0 && hopLink(resolved[i - 1].tokenOut!, p.tokenIn!, isWrappedNative) === "wrap").length : 0;
    const wrapNote = wrapHops
      ? ` Between hops, native ETH and WETH were exchanged ${wrapHops === 1 ? "once" : `${wrapHops} times`} (inferred from matching amounts; wrapping inside a contract emits no event the RPC shows).`
      : "";
    const distinctPools = new Set(resolved.map((p) => `${p.pool}|${p.poolId ?? ""}`)).size;
    const splitText = distinctPools > 1 ? `split across ${distinctPools} pools` : `in ${resolved.length} swaps through one pool`;
    const route =
      shape === "chain"
        ? [first.tokenIn!.token, ...resolved.map((p) => p.tokenOut!.token)].map(sym).join(" → ")
        : shape === "split"
          ? `${sym(first.tokenIn!.token)} → ${sym(first.tokenOut!.token)} ${splitText}`
          : resolved.map((p) => `${sym(p.tokenIn!.token)} → ${sym(p.tokenOut!.token)}`).join("; ");
    const hops = shape === "chain" && resolved.length > 1;
    const isCycle = hops && first.tokenIn!.token === last.tokenOut!.token;
    const nativeInvolved = spent.concat(got).some((c) => c.kind === "native") || resolved.some((p) => p.tokenIn!.token === null || p.tokenOut!.token === null);
    const internalIncluded = input.sources?.internalTransfers.status === "included";
    const nativeNote = !nativeInvolved
      ? ""
      : internalIncluded
        ? " ETH movements beyond the top-level transaction value come from Alchemy's internal-transfer index (third party), not from event logs, so confidence is capped at medium."
        : " ETH movements beyond the top-level transaction value (refunds, unwrap payouts) are not observable on this RPC, so confidence is capped at medium.";

    if (spent.length === 1 && got.length === 1 && shape !== "separate") {
      add({
        type: hops ? "multi-hop-swap" : "swap",
        summary: `${actorLabel} swapped ${fmt(spent[0].token, abs(spent[0].delta))} for ${fmt(got[0].token, got[0].delta)}${shape === "split" ? ` (${splitText})` : ""}`,
        confidence: actor === from && !nativeInvolved ? minConf : minConf === "high" ? "medium" : minConf,
        rationale: `${resolved.length} pool swap${resolved.length > 1 ? "s" : ""} (route ${route}) and the ${actor === from ? "sender's" : "called contract's"} net token balance changes are consistent.${actor === from ? "" : " The sender's own token balances did not change, so the called contract is treated as the executing actor."}${wrapNote}${nativeNote}`,
        evidence: [
          ...evidence,
          { kind: "transfer", ref: "netChanges", note: `${actorLabel} net balance changes derived from transfer logs` },
        ],
      });
    } else if (isCycle) {
      const diff = BigInt(last.tokenOut!.amount) - BigInt(first.tokenIn!.amount);
      add({
        type: "multi-hop-swap",
        summary: `Cyclic route ${route} across ${resolved.length} pools (${diff >= 0n ? "+" : ""}${fmt(first.tokenIn!.token, diff.toString())} at the route level)`,
        confidence: minConf === "high" ? "medium" : "low",
        rationale:
          `The route starts and ends in the same asset. This pattern is consistent with arbitrage, but intent cannot be proven from logs alone. Route-level result excludes the transaction fee.${wrapNote}`,
        evidence,
      });
    } else if (shape === "separate") {
      add({
        type: "swap",
        summary: `${resolved.length} separate swaps: ${resolved.map((p) => `${fmt(p.tokenIn!.token, p.tokenIn!.amount)} → ${fmt(p.tokenOut!.token, p.tokenOut!.amount)}`).join("; ")}`,
        confidence: minConf === "high" ? "medium" : minConf,
        rationale: "Each pool swap was reconstructed, but their legs do not connect into one route (one swap's output is not the next one's input), so they are reported as independent swaps rather than a single trade.",
        evidence,
      });
    } else {
      // Totals for a split are the sum over its pools (same token in, same token out); for a chain,
      // the first input and last output.
      const sumOf = (side: "tokenIn" | "tokenOut") => resolved.reduce((s, p) => s + BigInt(p[side]!.amount), 0n).toString();
      const inAmt = shape === "split" ? sumOf("tokenIn") : first.tokenIn!.amount;
      const outAmt = shape === "split" ? sumOf("tokenOut") : last.tokenOut!.amount;
      add({
        type: hops ? "multi-hop-swap" : "swap",
        summary: `Swap route ${route}: ${fmt(first.tokenIn!.token, inAmt)} in, ${fmt(last.tokenOut!.token, outAmt)} out`,
        confidence: minConf === "high" ? "medium" : minConf,
        rationale:
          "Pool swaps were reconstructed, but the sender's own balance changes do not show a single in/out pair (output may go to another recipient, or settle in native ETH through internal transfers).",
        evidence,
      });
    }
  } else if (pools.length) {
    add({
      type: "swap",
      summary: `${pools.length} pool swap event${pools.length > 1 ? "s" : ""} with unresolved direction`,
      confidence: "low",
      rationale: pools[0].rationale,
      evidence: pools.map((p) => ({ kind: "log", ref: `log:${p.swapLogIndex}`, note: "Swap event" })),
    });
  } else {
    const senderNet = nets.filter((c) => c.address === from && c.kind === "erc20");
    const spent = senderNet.filter((c) => c.delta.startsWith("-"));
    const got = senderNet.filter((c) => !c.delta.startsWith("-"));
    if (spent.length && got.length) {
      add({
        type: "asset-exchange",
        summary: `Sender exchanged ${spent.map((c) => fmt(c.token, abs(c.delta))).join(", ")} for ${got.map((c) => fmt(c.token, c.delta)).join(", ")}`,
        confidence: "medium",
        rationale: "Sender's balances moved in opposite directions within one transaction, but no recognised swap event was emitted.",
        evidence: [{ kind: "transfer", ref: "netChanges", note: "Derived from transfer logs" }],
      });
    }
  }

  // Liquidity: grouped per pool so busy transactions produce one entry per pool, not one per event.
  const liq = new Map<string, { type: "liquidity-add" | "liquidity-remove"; label: string; logs: number[] }>();
  for (const l of logs) {
    const k = l.event?.key;
    let type: "liquidity-add" | "liquidity-remove" | null = null;
    let label = "";
    if (k === "v2.mint" || k === "v3.mint" || k === "v3pm.increaseLiquidity") type = "liquidity-add";
    else if (k === "v2.burn" || k === "v3.burn" || k === "v3pm.decreaseLiquidity") type = "liquidity-remove";
    else if (k === "v4.modifyLiquidity") type = (argMap(l).liquidityDelta ?? "0").startsWith("-") ? "liquidity-remove" : "liquidity-add";
    if (!type) continue;
    if (k === "v4.modifyLiquidity") label = `V4-style pool ${shortAddr(l.topics[1])}`;
    else if (k?.startsWith("v3pm")) label = `position manager ${shortAddr(l.address)}`;
    else label = `pool ${shortAddr(l.address)}`;
    const gk = `${type}|${k === "v4.modifyLiquidity" ? l.topics[1] : l.address}`;
    const g = liq.get(gk) ?? { type, label, logs: [] };
    g.logs.push(l.index);
    liq.set(gk, g);
  }
  for (const g of liq.values()) {
    const n = g.logs.length;
    add({
      type: g.type,
      summary: `${g.type === "liquidity-add" ? "Liquidity added to" : "Liquidity removed from"} ${g.label}${n > 1 ? ` (${n} events)` : ""}`,
      confidence: "high",
      rationale: n > 1 ? `${n} recognised liquidity events for the same pool in this transaction.` : "Recognised liquidity event emitted.",
      evidence: [
        ...g.logs.slice(0, 8).map((i): Evidence => ({ kind: "log", ref: `log:${i}`, note: "Liquidity event" })),
        ...(n > 8 ? [{ kind: "log" as const, ref: `+${n - 8}`, note: `${n - 8} more events in the Events tab` }] : []),
      ],
    });
  }

  // Approvals by sender
  for (const l of logs) {
    if (l.event?.key !== "erc20.approval") continue;
    const a = argMap(l);
    if (lc(a.owner) !== from) continue;
    const unlimited = a.value === MAX_UINT256;
    add({
      type: "approval",
      summary: `Sender approved ${shortAddr(a.spender)} to spend ${unlimited ? `unlimited ${input.tokens[l.address]?.symbol ?? "tokens"}` : fmt(l.address, a.value)}`,
      confidence: "high",
      rationale: unlimited
        ? "Approval event with maximum uint256 allowance. The spender can move any amount of this token until revoked."
        : "Approval event emitted by the token contract with the sender as owner.",
      evidence: [{ kind: "log", ref: `log:${l.index}`, note: "Approval event" }],
    });
  }

  // Wrap / unwrap: only for a token contract (any contract can emit WETH9-signature events).
  for (const l of logs) {
    if (l.event?.key !== "weth.deposit" && l.event?.key !== "weth.withdrawal") continue;
    const emitter = wrapEmitter(l.address, input.tokens, input.kinds);
    if (!emitter) continue;
    const a = argMap(l);
    const sym = input.tokens[l.address]?.symbol ?? shortAddr(l.address);
    const why =
      emitter === "official"
        ? `${l.event.name} event emitted by the official ${sym} contract (Robinhood's published token list).`
        : `${l.event.name} event matches the WETH9 interface and its emitter reports token metadata (${sym}), but it is not the official wrapped ETH, so that it wraps native ETH is not verified.`;
    const evidence: Evidence[] = [{ kind: "log", ref: `log:${l.index}`, note: `${l.event.name} event` }];
    if (l.event.key === "weth.deposit")
      add({ type: "wrap", summary: `Wrapped ${formatAmount(a.wad, 18)} ${input.nativeSymbol} into ${sym}`, confidence: emitter === "official" ? "high" : "medium", rationale: why, evidence });
    else add({ type: "unwrap", summary: `Unwrapped ${formatAmount(a.wad, 18)} ${sym} to ${input.nativeSymbol}`, confidence: emitter === "official" ? "high" : "medium", rationale: why, evidence });
  }

  // Simple transfers when nothing richer was found
  const hasRich = out.some((i) => ["swap", "multi-hop-swap", "asset-exchange", "liquidity-add", "liquidity-remove"].includes(i.type));
  if (!hasRich) {
    const nonNative = transfers.filter((t) => t.kind !== "native");
    for (const t of nonNative.slice(0, 5)) {
      if (t.flag) {
        add({
          type: t.flag,
          summary: `${t.flag === "mint" ? "Minted" : "Burned"} ${t.kind === "erc721" ? `NFT #${t.tokenId}` : fmt(t.token, t.amount)} ${t.flag === "mint" ? `to ${shortAddr(t.to)}` : `from ${shortAddr(t.from)}`}`,
          confidence: "high",
          rationale: `Transfer ${t.flag === "mint" ? "from" : "to"} the zero address is the standard ${t.flag} convention.`,
          evidence: [{ kind: "log", ref: `log:${t.logIndex}`, note: "Transfer event" }],
        });
      } else if (t.kind === "erc721" || t.kind === "erc1155") {
        add({
          type: "nft-transfer",
          summary: `Transferred ${t.kind === "erc721" ? `NFT #${t.tokenId}` : `${t.amount} × id ${t.tokenId}`} from ${shortAddr(t.from)} to ${shortAddr(t.to)}`,
          confidence: "high",
          rationale: "Standard NFT transfer event.",
          evidence: [{ kind: "log", ref: `log:${t.logIndex}`, note: "Transfer event" }],
        });
      } else {
        add({
          type: "token-transfer",
          summary: `Transferred ${fmt(t.token, t.amount)} from ${shortAddr(t.from)} to ${shortAddr(t.to)}`,
          confidence: "high",
          rationale: "Standard ERC-20 Transfer event emitted by the token contract.",
          evidence: [{ kind: "log", ref: `log:${t.logIndex}`, note: "Transfer event" }],
        });
      }
    }
    if (nonNative.length > 5) {
      add({
        type: "token-transfer",
        summary: `${nonNative.length - 5} further token transfers`,
        confidence: "high",
        rationale: "See the asset flow section for the full list.",
        evidence: [],
      });
    }
  }

  // A plain value transfer (no calldata). The top-level value is verified whatever the recipient is;
  // what the recipient's code did with it afterwards (delegated wallet, receive/fallback) is not observable.
  const value = BigInt(input.tx.value);
  const toKind = to ? input.kinds[to] : undefined;
  if (value > 0n && to && input.tx.input === "0x" && (toKind === "eoa" || toKind === "delegated" || (toKind === "contract" && !out.length))) {
    add({
      type: "native-transfer",
      summary: `Sent ${fmt(null, value.toString())} to ${shortAddr(to)}${toKind === "delegated" ? " (EIP-7702 delegated wallet)" : toKind === "contract" ? " (contract)" : ""}`,
      confidence: toKind === "contract" ? "medium" : "high",
      rationale:
        toKind === "eoa"
          ? "Value transfer with no calldata to an address without bytecode."
          : toKind === "delegated"
            ? "Value transfer with no calldata to an account that delegates to code (EIP-7702). The ETH arrived; whatever its delegated code did on receipt is not observable without call tracing."
            : "Value transfer with no calldata to a contract, so its receive or fallback function ran. The ETH arrived; any onward movement by the contract is not observable without call tracing.",
      evidence: [{ kind: "tx", ref: "tx.value", note: value.toString() }],
    });
  }

  if (!out.length) {
    add({
      type: "contract-call",
      summary: input.analysis.call.match ? `Called ${input.analysis.call.match.name}() on ${shortAddr(to ?? "")}` : `Contract interaction with ${shortAddr(to ?? "")}`,
      confidence: "low",
      rationale: "No recognised asset movement or protocol pattern. Inspect the raw events below.",
      evidence: [{ kind: "tx", ref: "tx.input", note: input.analysis.call.selector ?? "no calldata" }],
    });
  }
  return rankInterpretations(out);
}

const PRIORITY: Record<Interpretation["type"], number> = {
  "failed-execution": 0,
  "token-warning": 1,
  "contract-deployment": 1,
  "multi-hop-swap": 2,
  swap: 2,
  "asset-exchange": 3,
  "liquidity-add": 4,
  "liquidity-remove": 4,
  "native-transfer": 5,
  "token-transfer": 6,
  "nft-transfer": 6,
  mint: 7,
  burn: 7,
  wrap: 8,
  unwrap: 8,
  approval: 9,
  "contract-call": 10,
};

/** Most consequential first; ties keep emission order. Ids are re-numbered to match display order. */
export function rankInterpretations(list: Interpretation[]): Interpretation[] {
  return list
    .map((x, i) => ({ x, i }))
    .sort((a, b) => PRIORITY[a.x.type] - PRIORITY[b.x.type] || a.i - b.i)
    .map(({ x }, i) => ({ ...x, id: `i:${i}` }));
}
