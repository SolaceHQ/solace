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
  TxReconstruction,
} from "./types";
import type { NetworkId } from "@/config/chains";

export const ZERO: Hex = "0x0000000000000000000000000000000000000000";
const MAX_ENTITY_LOOKUPS = 80;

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
}

export function analyze(tx: RawTx, receipt: RawReceipt): Analysis {
  const logs = receipt.logs.map(decodeLog).sort((a, b) => a.index - b.index);
  const transfers: AssetTransfer[] = [];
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
      provenance: "verified",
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
      provenance: "verified",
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
        ids.forEach((id, i) => transfers.push(mk("erc1155", a.from, a.to, vals[i] ?? "0", id, `.${i}`)));
        break;
      }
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

function buildPools(input: ReconstructInput, logs: DecodedLog[], transfers: AssetTransfer[]): PoolInteraction[] {
  const pools: PoolInteraction[] = [];
  const lastSwapAt = new Map<string, number>();
  const erc20 = transfers.filter((t) => t.kind === "erc20");

  for (const log of logs) {
    const key = log.event?.key;
    if (key !== "v2.swap" && key !== "v3.swap" && key !== "v4.swap") continue;
    const a = argMap(log);
    const protocol = key === "v2.swap" ? "uniswap-v2" : key === "v3.swap" ? "uniswap-v3" : "uniswap-v4";
    const pool = log.address;
    const poolId = key === "v4.swap" ? log.topics[1] : null;
    const windowKey = `${pool}|${poolId ?? ""}`;
    const prev = lastSwapAt.get(windowKey) ?? -1;
    lastSwapAt.set(windowKey, log.index);

    // Event-level legs: [token, amountIn] and [token, amountOut]
    let inLeg: { token: Hex | null; amount: string } | null = null;
    let outLeg: { token: Hex | null; amount: string } | null = null;
    const ev: Evidence = { kind: "log", ref: `log:${log.index}`, note: `${log.event!.label} event` };
    const pairEvidence: Evidence[] = [];
    let pairKnown = false;

    if (protocol === "uniswap-v4") {
      const info = input.v4Pools[poolId!];
      if (info) {
        pairKnown = true;
        pairEvidence.push({
          kind: "log",
          ref: `tx:${info.initTx}`,
          note: `Pool currencies from Initialize event at block ${info.initBlock}`,
        });
        // V4 amounts are from the swapper's perspective: negative = paid into the pool.
        const c0 = info.currency0 === ZERO ? null : info.currency0;
        const c1 = info.currency1 === ZERO ? null : info.currency1;
        const a0 = a.amount0;
        const a1 = a.amount1;
        if (a0.startsWith("-") && !a1.startsWith("-")) {
          inLeg = { token: c0, amount: abs(a0) };
          outLeg = { token: c1, amount: a1 };
        } else if (a1.startsWith("-") && !a0.startsWith("-")) {
          inLeg = { token: c1, amount: abs(a1) };
          outLeg = { token: c0, amount: a0 };
        }
      }
    } else {
      const pt = input.poolTokens[pool];
      if (pt) {
        pairKnown = true;
        pairEvidence.push({ kind: "call", ref: `call:${pool}.token0/token1`, note: "Pool token pair read via eth_call" });
        if (protocol === "uniswap-v3") {
          // V3 amounts are pool deltas: positive = received by the pool.
          if (!a.amount0.startsWith("-") && a.amount1.startsWith("-")) {
            inLeg = { token: pt.token0, amount: a.amount0 };
            outLeg = { token: pt.token1, amount: abs(a.amount1) };
          } else if (!a.amount1.startsWith("-") && a.amount0.startsWith("-")) {
            inLeg = { token: pt.token1, amount: a.amount1 };
            outLeg = { token: pt.token0, amount: abs(a.amount0) };
          }
        } else {
          const in0 = BigInt(a.amount0In), in1 = BigInt(a.amount1In), out0 = BigInt(a.amount0Out), out1 = BigInt(a.amount1Out);
          if (in0 > 0n && out1 > 0n) {
            inLeg = { token: pt.token0, amount: (in0 - out0 > 0n ? in0 - out0 : in0).toString() };
            outLeg = { token: pt.token1, amount: out1.toString() };
          } else if (in1 > 0n && out0 > 0n) {
            inLeg = { token: pt.token1, amount: (in1 - out1 > 0n ? in1 - out1 : in1).toString() };
            outLeg = { token: pt.token0, amount: out0.toString() };
          }
        }
      }
    }

    // Correlate with transfers into/out of the pool between the previous swap on this pool and this one.
    // V4 settles after the swap, so look ahead for the PoolManager.
    const inWindow = (t: AssetTransfer) =>
      t.logIndex !== null &&
      (protocol === "uniswap-v4" ? t.logIndex > prev : t.logIndex > prev && t.logIndex < log.index);
    const matchLeg = (leg: { token: Hex | null; amount: string } | null, dir: "in" | "out") => {
      if (!leg || !leg.token) return null;
      return erc20.find(
        (t) =>
          inWindow(t) &&
          t.token === leg.token &&
          t.amount === leg.amount &&
          (dir === "in" ? t.to === pool : t.from === pool),
      ) ?? null;
    };
    const tin = matchLeg(inLeg, "in");
    const tout = matchLeg(outLeg, "out");

    let confidence: PoolInteraction["confidence"] = "low";
    let rationale: string;
    if (inLeg && outLeg) {
      const nativeLegs = (inLeg.token === null ? 1 : 0) + (outLeg.token === null ? 1 : 0);
      const matched = (tin ? 1 : 0) + (tout ? 1 : 0);
      if (matched + nativeLegs >= 2) {
        confidence = "high";
        rationale = "Swap event amounts, the pool's token pair, and token transfer logs all agree.";
      } else if (matched === 1 || nativeLegs) {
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
      rationale = "Swap event amounts do not describe a simple one-in, one-out exchange.";
    }

    const legEvidence = (t: AssetTransfer | null): Evidence[] =>
      t ? [ev, ...pairEvidence, { kind: "transfer", ref: `log:${t.logIndex}`, note: "Matching transfer log" }] : [ev, ...pairEvidence];

    pools.push({
      id: `pool:${log.index}`,
      pool,
      protocol,
      swapLogIndex: log.index,
      poolId,
      tokenIn: inLeg ? { ...inLeg, evidence: legEvidence(tin) } : null,
      tokenOut: outLeg ? { ...outLeg, evidence: legEvidence(tout) } : null,
      provenance: "inferred",
      confidence,
      rationale,
    });
  }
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

  for (const log of logs) {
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
          t.flag === "mint"
            ? `To ${t.to}`
            : t.flag === "burn"
              ? `From ${t.from}`
              : `${t.from} → ${t.to}`,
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
      step({
        kind: "event",
        title: log.event.label,
        detail: describeEvent(log, tokens, fmt),
        address: log.address,
        logIndex: log.index,
        provenance: "verified",
        transferIds: [],
      });
    } else {
      step({
        kind: "event",
        title: "Unrecognised event",
        detail: log.topics[0] ? `topic0 ${log.topics[0]}` : "Anonymous event (no topics)",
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
    "Internal calls and internal ETH transfers are not visible: the Robinhood Chain public RPC does not expose debug_* or trace_* methods. Asset flows are reconstructed from event logs and the top-level transaction value.",
    "Token names, symbols and decimals are self-reported by each token contract and are not proof of identity.",
    "Account type (wallet vs contract) reflects current bytecode, not bytecode at the time of this transaction.",
  ];
  const undecoded = logs.filter((l) => !l.event).length;
  if (undecoded) limitations.push(`${undecoded} event log${undecoded === 1 ? " is" : "s are"} not in Solace's signature registry and shown raw.`);
  if (analysis.entitiesTruncated) limitations.push(`Account type lookups were limited to the first ${MAX_ENTITY_LOOKUPS} entities.`);
  if (input.v4LookupFailed) limitations.push("V4 pool currencies could not be resolved because the Initialize event lookup failed.");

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
    source: {
      rpcHost: input.rpcHost,
      fetchedAt: input.fetchedAt,
      confirmations: Math.max(0, input.head - blockNumber),
    },
  };
}

function protocolName(p: PoolInteraction["protocol"]) {
  return p === "uniswap-v2" ? "V2-style" : p === "uniswap-v3" ? "V3-style" : "V4-style";
}

export function shortAddr(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

function describeEvent(log: DecodedLog, tokens: Record<string, TokenMeta>, fmt: (t: Hex | null, a: string) => string): string {
  const a = argMap(log);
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
    const routeTokens = [first.tokenIn!.token, ...resolved.map((p) => p.tokenOut!.token)];
    const route = routeTokens.map((t) => (t === null ? input.nativeSymbol : (input.tokens[t]?.symbol ?? shortAddr(t)))).join(" → ");
    const isCycle = resolved.length > 1 && first.tokenIn!.token === last.tokenOut!.token;

    if (spent.length === 1 && got.length === 1) {
      add({
        type: resolved.length > 1 ? "multi-hop-swap" : "swap",
        summary: `${actorLabel} swapped ${fmt(spent[0].token, abs(spent[0].delta))} for ${fmt(got[0].token, got[0].delta)}`,
        confidence: actor === from ? minConf : minConf === "high" ? "medium" : minConf,
        rationale: `${resolved.length} pool swap${resolved.length > 1 ? "s" : ""} (route ${route}) and the ${actor === from ? "sender's" : "called contract's"} net token balance changes are consistent.${actor === from ? "" : " The sender's own token balances did not change, so the called contract is treated as the executing actor."}`,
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
          "The route starts and ends in the same asset. This pattern is consistent with arbitrage, but intent cannot be proven from logs alone. Route-level result excludes the transaction fee.",
        evidence,
      });
    } else {
      add({
        type: resolved.length > 1 ? "multi-hop-swap" : "swap",
        summary: `Swap route ${route}: ${fmt(first.tokenIn!.token, first.tokenIn!.amount)} in, ${fmt(last.tokenOut!.token, last.tokenOut!.amount)} out`,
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

  // Liquidity
  for (const l of logs) {
    const k = l.event?.key;
    if (k === "v2.mint" || k === "v3.mint" || k === "v3pm.increaseLiquidity") {
      add({ type: "liquidity-add", summary: `Liquidity added (${l.event!.label})`, confidence: "high", rationale: "Recognised liquidity event emitted.", evidence: [{ kind: "log", ref: `log:${l.index}`, note: l.event!.label }] });
    } else if (k === "v2.burn" || k === "v3.burn" || k === "v3pm.decreaseLiquidity") {
      add({ type: "liquidity-remove", summary: `Liquidity removed (${l.event!.label})`, confidence: "high", rationale: "Recognised liquidity event emitted.", evidence: [{ kind: "log", ref: `log:${l.index}`, note: l.event!.label }] });
    } else if (k === "v4.modifyLiquidity") {
      const d = argMap(l).liquidityDelta ?? "0";
      add({
        type: d.startsWith("-") ? "liquidity-remove" : "liquidity-add",
        summary: `${d.startsWith("-") ? "Liquidity removed from" : "Liquidity added to"} V4-style pool ${shortAddr(l.topics[1])}`,
        confidence: "high",
        rationale: "ModifyLiquidity event liquidityDelta sign.",
        evidence: [{ kind: "log", ref: `log:${l.index}`, note: `liquidityDelta ${d}` }],
      });
    }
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

  // Wrap / unwrap
  for (const l of logs) {
    const a = argMap(l);
    if (l.event?.key === "weth.deposit") {
      add({ type: "wrap", summary: `Wrapped ${formatAmount(a.wad, 18)} ${input.nativeSymbol} into ${input.tokens[l.address]?.symbol ?? shortAddr(l.address)}`, confidence: "medium", rationale: "Deposit event matches the WETH9 interface. Whether the contract is canonical wrapped ETH is not verified.", evidence: [{ kind: "log", ref: `log:${l.index}`, note: "Deposit event" }] });
    } else if (l.event?.key === "weth.withdrawal") {
      add({ type: "unwrap", summary: `Unwrapped ${formatAmount(a.wad, 18)} ${input.tokens[l.address]?.symbol ?? shortAddr(l.address)} to ${input.nativeSymbol}`, confidence: "medium", rationale: "Withdrawal event matches the WETH9 interface. Whether the contract is canonical wrapped ETH is not verified.", evidence: [{ kind: "log", ref: `log:${l.index}`, note: "Withdrawal event" }] });
    }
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

  const value = BigInt(input.tx.value);
  if (value > 0n && to && input.kinds[to] === "eoa" && input.tx.input === "0x") {
    add({
      type: "native-transfer",
      summary: `Sent ${fmt(null, value.toString())} to ${shortAddr(to)}`,
      confidence: "high",
      rationale: "Value transfer with no calldata to an address without bytecode.",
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
  return out;
}
