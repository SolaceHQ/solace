/**
 * Cross-check of provider-reported internal ETH transfers against archive balances. Pure.
 *
 * For an address A, the expected balance change across block B is the sum of every ETH
 * movement touching A in B: top-level values of successful transactions, fees for
 * transactions A sent (charged even when they revert), and every internal transfer in B.
 * If the actual archive delta equals that sum exactly, A's movements are confirmed.
 * Any difference (other mechanisms, missing data) yields "inconclusive", never "false".
 */
export interface BlockTxLite {
  hash: string;
  from: string;
  to: string | null;
  value: bigint;
  success: boolean;
  feeWei: bigint;
}
export interface InternalLite {
  hash: string;
  from: string;
  to: string;
  amount: bigint;
}

export function expectedDelta(address: string, txs: BlockTxLite[], internal: InternalLite[]): bigint {
  const a = address.toLowerCase();
  let d = 0n;
  for (const t of txs) {
    if (t.from.toLowerCase() === a) d -= t.feeWei;
    if (!t.success) continue;
    if (t.from.toLowerCase() === a) d -= t.value;
    if (t.to && t.to.toLowerCase() === a) d += t.value;
  }
  for (const i of internal) {
    if (i.from.toLowerCase() === a) d -= i.amount;
    if (i.to.toLowerCase() === a) d += i.amount;
  }
  return d;
}

export type CrossCheck = "confirmed" | "inconclusive" | "not-checked";

/** Per-transfer status: confirmed only when both endpoints' balance changes are fully explained. */
export function transferCheck(from: string, to: string, byAddress: Map<string, CrossCheck>): CrossCheck {
  const f = byAddress.get(from.toLowerCase()) ?? "not-checked";
  const t = byAddress.get(to.toLowerCase()) ?? "not-checked";
  if (f === "confirmed" && t === "confirmed") return "confirmed";
  if (f === "not-checked" && t === "not-checked") return "not-checked";
  return f === "inconclusive" || t === "inconclusive" ? "inconclusive" : "not-checked";
}
