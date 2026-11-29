/**
 * Visual asset-flow model. Pure, built only from a TxReconstruction.
 *
 * Lanes are the addresses that appear in reconstructed movements (plus explicit pseudo-lanes
 * for mint, burn and the network fee). Rows are movements in execution order:
 *   native value (top-level call) -> token transfers by log index -> internal ETH transfers
 *   (provider-reported, in call-tree order; their order relative to events is not observable)
 *   -> network fee.
 * Nothing is invented: every row is a verified transfer, the verified top-level value, or the
 * fee derived from the receipt. Swap legs without a matching transfer log (native ETH settled
 * internally, routed legs) are reported as notes, never drawn as edges.
 */
import type { AssetTransfer, EntityKind, Hex, PoolInteraction, TokenMeta, TxReconstruction } from "@/lib/reconstruct/types";
import { formatAmount } from "@/lib/format/units";

export type LaneRole = "sender" | "called" | "created" | "pool" | "pool-manager" | "token" | "recipient" | "other" | "mint" | "burn" | "fee";

export interface Lane {
  id: string; // address, or "mint" | "burn" | "fee"
  address: Hex | null;
  role: LaneRole;
  kind: EntityKind | null;
  /** Net change per asset for this lane (derived), keyed by asset key. */
  net: Record<string, string>;
}

export type RowKind = "native" | "internal" | "transfer" | "mint" | "burn" | "swap-in" | "swap-out" | "fee";

export interface FlowRow {
  id: string;
  seq: number;
  kind: RowKind;
  from: string; // lane id
  to: string; // lane id
  asset: string; // token address or "native"
  /** Asset standard, so an ERC-1155 quantity is never drawn like a single NFT. "native" for ETH and the fee. */
  assetKind: AssetTransfer["kind"];
  token: Hex | null;
  amount: string;
  tokenId: string | null;
  scaled: string | null;
  logIndex: number | null;
  provenance: "verified" | "derived" | "indexed";
  swapId: string | null;
  /** Internal ETH: provider and cross-check status. */
  internal: AssetTransfer["internal"];
  transferId: string | null;
}

export interface SwapMark {
  id: string;
  lane: string;
  protocol: PoolInteraction["protocol"];
  confidence: PoolInteraction["confidence"];
  inRow: string | null;
  outRow: string | null;
  rationale: string;
  /** Legs the event describes but no transfer log shows. */
  unshownLegs: { side: "in" | "out"; token: Hex | null; amount: string; reason: string }[];
  logIndex: number;
}

export interface FlowModel {
  lanes: Lane[];
  rows: FlowRow[];
  assets: string[];
  swaps: SwapMark[];
  notes: string[];
}

const ZERO = "0x0000000000000000000000000000000000000000";
export const assetKey = (token: Hex | null) => token ?? "native";

/**
 * Label for a movement. ERC-1155 keeps its quantity ("5 × #7 GAME"): drawing it like an NFT would
 * hide how many units moved. ERC-721 shows the token id; fungible assets their formatted amount.
 */
export function flowAmountText(
  row: Pick<FlowRow, "asset" | "assetKind" | "token" | "amount" | "tokenId">,
  tokens: Record<string, TokenMeta>,
  nativeSymbol = "ETH",
): string {
  const sym = row.asset === "native" ? nativeSymbol : (tokens[row.asset]?.symbol ?? `${row.asset.slice(0, 6)}…${row.asset.slice(-4)}`);
  const id = row.tokenId ? (row.tokenId.length > 10 ? `${row.tokenId.slice(0, 8)}…` : row.tokenId) : "";
  if (row.assetKind === "erc1155") return `${row.amount} × #${id} ${sym}`;
  if (row.assetKind === "erc721") return `#${id} ${sym}`;
  const dec = row.token ? (tokens[row.token]?.decimals ?? null) : 18;
  return `${formatAmount(row.amount, dec, 4)} ${sym}`;
}

/** Where a movement's evidence comes from, in words (for screen readers and the legend). */
export function provenanceText(row: Pick<FlowRow, "kind" | "provenance" | "logIndex" | "internal">): string {
  if (row.kind === "fee") return "derived from the receipt";
  if (row.internal) return row.provenance === "verified" ? "internal ETH reported by Alchemy, confirmed by archive balances" : "internal ETH reported by Alchemy, not independently confirmed";
  if (row.logIndex !== null) return `verified by event log ${row.logIndex}`;
  return "verified top-level transaction value";
}

export function buildFlow(r: TxReconstruction, opts: { includeFee?: boolean } = {}): FlowModel {
  const includeFee = opts.includeFee ?? true;
  const rows: FlowRow[] = [];
  const notes: string[] = [];
  const kindOf = new Map(r.entities.map((e) => [e.address, e.kind]));

  const laneFor = (addr: Hex, flag: "mint" | "burn" | null, side: "from" | "to") => {
    if (addr === ZERO && flag === "mint" && side === "from") return "mint";
    if (addr === ZERO && flag === "burn" && side === "to") return "burn";
    return addr;
  };

  // Swap legs that are backed by a matching transfer log (evidence kind "transfer").
  const legOf = new Map<number, { swapId: string; side: "in" | "out" }>();
  const internalLegOf = new Map<string, { swapId: string; side: "in" | "out" }>();
  for (const p of r.pools) {
    for (const [side, leg] of [["in", p.tokenIn], ["out", p.tokenOut]] as const) {
      const ev = leg?.evidence.find((e) => e.kind === "transfer");
      const m = ev?.ref.match(/^log:(\d+)$/);
      if (m) legOf.set(Number(m[1]), { swapId: p.id, side });
      const im = ev?.ref.match(/^internal:(.+)$/);
      if (im) internalLegOf.set(im[1], { swapId: p.id, side });
    }
  }

  const push = (row: Omit<FlowRow, "seq">) => rows.push({ ...row, seq: rows.length });

  const native = r.transfers.find((t) => t.kind === "native" && !t.internal);
  if (native) {
    push({ id: native.id, kind: "native", from: native.from, to: native.to, asset: "native", assetKind: "native", token: null, amount: native.amount, tokenId: null, scaled: null, logIndex: null, provenance: "verified", swapId: null, transferId: native.id, internal: null });
  }
  const logged = r.transfers.filter((t): t is AssetTransfer & { logIndex: number } => t.logIndex !== null).sort((a, b) => a.logIndex - b.logIndex || a.id.localeCompare(b.id));
  for (const t of logged) {
    const leg = legOf.get(t.logIndex);
    const kind: RowKind = t.flag === "mint" ? "mint" : t.flag === "burn" ? "burn" : leg ? (leg.side === "in" ? "swap-in" : "swap-out") : "transfer";
    push({
      id: t.id,
      kind,
      from: laneFor(t.from, t.flag, "from"),
      to: laneFor(t.to, t.flag, "to"),
      asset: assetKey(t.token),
      assetKind: t.kind,
      token: t.token,
      amount: t.amount,
      tokenId: t.kind === "erc721" || t.kind === "erc1155" ? t.tokenId : null,
      scaled: t.scaled?.amount ?? null,
      logIndex: t.logIndex,
      provenance: "verified",
      swapId: leg?.swapId ?? null,
      transferId: t.id,
      internal: null,
    });
  }
  for (const t of r.transfers.filter((x) => x.internal)) {
    const leg = internalLegOf.get(t.id);
    push({
      id: t.id,
      kind: leg ? (leg.side === "in" ? "swap-in" : "swap-out") : "internal",
      from: t.from,
      to: t.to,
      asset: "native",
      assetKind: "native",
      token: null,
      amount: t.amount,
      tokenId: null,
      scaled: null,
      logIndex: null,
      provenance: t.provenance,
      swapId: leg?.swapId ?? null,
      transferId: t.id,
      internal: t.internal,
    });
  }
  if (includeFee && BigInt(r.fee.feeWei) > 0n) {
    push({ id: "fee", kind: "fee", from: r.from, to: "fee", asset: "native", assetKind: "native", token: null, amount: r.fee.feeWei, tokenId: null, scaled: null, logIndex: null, provenance: "derived", swapId: null, transferId: null, internal: null });
  }

  // Swap marks, with legs the event describes but no transfer shows.
  const swaps: SwapMark[] = r.pools.map((p) => {
    const inRow = rows.find((x) => x.swapId === p.id && x.kind === "swap-in")?.id ?? null;
    const outRow = rows.find((x) => x.swapId === p.id && x.kind === "swap-out")?.id ?? null;
    const unshownLegs: SwapMark["unshownLegs"] = [];
    for (const [side, leg, row] of [["in", p.tokenIn, inRow], ["out", p.tokenOut, outRow]] as const) {
      if (leg && !row)
        unshownLegs.push({
          side,
          token: leg.token,
          amount: leg.amount,
          reason:
            leg.token !== null
              ? "No transfer log matches this leg exactly (fee-on-transfer token or settlement through another contract)."
              : r.sources?.internalTransfers.status === "included"
                ? "Native ETH settled internally, and no internal ETH transfer reported by Alchemy matches this leg exactly."
                : "Native ETH settled internally; internal transfers are not observable on this RPC.",
        });
    }
    return { id: p.id, lane: p.pool, protocol: p.protocol, confidence: p.confidence, inRow, outRow, rationale: p.rationale, unshownLegs, logIndex: p.swapLogIndex };
  });
  for (const s of swaps) if (s.unshownLegs.length) notes.push(`Swap at log ${s.logIndex}: ${s.unshownLegs.length} leg${s.unshownLegs.length > 1 ? "s are" : " is"} described by the swap event but not shown as a movement because no transfer log records it.`);
  if (r.status === "reverted") notes.push("The transaction reverted: no asset movement persisted. Only the fee is shown.");
  if (r.sources?.internalTransfers.status === "included") {
    const n = r.transfers.filter((t) => t.internal).length;
    notes.push(`${n} internal ETH movement${n === 1 ? "" : "s"} reported by Alchemy (third-party index), drawn after the event-log movements because their order relative to events is not observable.`);
  } else {
    notes.push("Internal ETH transfers are not observable on this RPC, so native ETH moved by contracts is not drawn.");
  }

  // Lanes: sender, called contract, then by first appearance; pseudo-lanes at the edges.
  const order: string[] = [];
  const add = (id: string) => {
    if (!order.includes(id)) order.push(id);
  };
  const used = new Set(rows.flatMap((x) => [x.from, x.to]));
  if (used.has(r.from)) add(r.from);
  if (r.to && used.has(r.to)) add(r.to);
  for (const row of rows) {
    add(row.from);
    add(row.to);
  }
  for (const s of swaps) if (used.has(s.lane)) add(s.lane);
  const pseudo = ["mint", "burn", "fee"];
  const ordered = [...order.filter((id) => id === "mint"), ...order.filter((id) => !pseudo.includes(id)), ...order.filter((id) => id === "burn" || id === "fee")];

  const poolIds = new Set(r.pools.map((p) => p.pool));
  const tokenIds = new Set(Object.keys(r.tokens));
  const net = (id: string): Record<string, string> => {
    const m: Record<string, bigint> = {};
    for (const x of rows) {
      if (x.kind === "fee" || x.tokenId) continue;
      if (x.from === id) m[x.asset] = (m[x.asset] ?? 0n) - BigInt(x.amount);
      if (x.to === id) m[x.asset] = (m[x.asset] ?? 0n) + BigInt(x.amount);
    }
    return Object.fromEntries(Object.entries(m).filter(([, v]) => v !== 0n).map(([k, v]) => [k, v.toString()]));
  };
  const lanes: Lane[] = ordered.map((id) => {
    if (pseudo.includes(id)) return { id, address: null, role: id as LaneRole, kind: null, net: {} };
    const a = id as Hex;
    // The transaction's target is a "called contract" only when it has code: a plain value transfer to an
    // account without code goes to a recipient, and a deployment's target is the created contract.
    const role: LaneRole =
      a === r.from
        ? "sender"
        : a === r.contractCreated
          ? "created"
          : a === r.to
            ? kindOf.get(a) === "eoa"
              ? "recipient"
              : "called"
            : poolIds.has(a)
              ? r.pools.find((p) => p.pool === a)?.protocol === "uniswap-v4"
                ? "pool-manager"
                : "pool"
              : tokenIds.has(a)
                ? "token"
                : "other";
    return { id, address: a, role, kind: kindOf.get(a) ?? null, net: net(id) };
  });

  const assets = [...new Set(rows.filter((x) => x.kind !== "fee").map((x) => x.asset))];
  return { lanes, rows, assets, swaps, notes };
}
