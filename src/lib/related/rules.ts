/**
 * Cross-transaction relationship rules. Pure and deterministic.
 *
 * Every relationship is grounded in structure visible in event logs, never in timing or
 * shared addresses alone:
 *  - approval-enabled / approval-used: a token left an externally owned account in a
 *    transaction that did not call the token, so a contract moved it under an allowance;
 *    the operative Approval names a spender that participated in the spending transaction.
 *  - pool-state-before / pool-state-after: both transactions changed the same pool's state,
 *    in a verified order; AMM execution depends on the state left by earlier changes.
 *  - possible-sandwich: same actor trades the same pool before and after, front-run in the
 *    same direction and back-run in the opposite direction. Pattern only; intent unproven.
 *  - lp-position: events for the same position NFT on the same position manager.
 *  - asset-inflow / asset-outflow: adjacent movements of the same token through the actor.
 *    Tokens are fungible, so continuity of specific units cannot be proven.
 */
import type { Confidence, Hex } from "@/lib/reconstruct/types";

export type RelationshipType =
  | "approval-enabled"
  | "approval-used"
  | "pool-state-before"
  | "pool-state-after"
  | "possible-sandwich"
  | "lp-position"
  | "asset-inflow"
  | "asset-outflow";

export interface Ref {
  block: number;
  position: number; // transaction index
  logIndex: number; // -1 when the reference is to the transaction as a whole
}

export interface RelEvidence {
  /** "this" = the investigated transaction, "related" = the linked one. */
  side: "this" | "related";
  ref: string; // e.g. "log:12"
  note: string;
}

export interface Relationship {
  id: string;
  type: RelationshipType;
  direction: "before" | "after";
  tx: Hex;
  at: Ref;
  summary: string;
  provenance: "verified" | "derived" | "inferred";
  confidence: Confidence;
  rationale: string;
  evidence: RelEvidence[];
  /** Optional on-chain check from an archive-state provider (e.g. allowance before the spend). */
  verification?: { source: "alchemy-archive"; outcome: "consistent" | "inconsistent" | "unavailable"; detail: string };
}

export const cmpRef = (a: Ref, b: Ref) => a.block - b.block || a.position - b.position || a.logIndex - b.logIndex;
export const before = (a: Ref, b: Ref) => cmpRef(a, b) < 0;

// ---------- approvals ----------

export interface TransferLite {
  token: Hex;
  from: Hex;
  to: Hex;
  amount: string;
  logIndex: number;
}

export interface AllowanceSpend {
  token: Hex;
  owner: Hex;
  amount: string;
  logIndex: number;
}

/**
 * Transfers that must have been executed under an allowance: tokens leaving an externally
 * owned account (no code, not EIP-7702 delegated) in a transaction whose top-level call was
 * not to the token contract. An EOA cannot run code, so a contract moved the tokens.
 */
export function allowanceSpends(
  txTo: Hex | null,
  transfers: TransferLite[],
  kinds: Record<string, string>,
): AllowanceSpend[] {
  const out: AllowanceSpend[] = [];
  const seen = new Set<string>();
  for (const t of transfers) {
    if (/^0x0{40}$/.test(t.from) || kinds[t.from] !== "eoa" || txTo === t.token) continue;
    const key = `${t.token}|${t.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ token: t.token, owner: t.from, amount: t.amount, logIndex: t.logIndex });
  }
  return out;
}

export interface ApprovalLog {
  tx: Hex;
  at: Ref;
  token: Hex;
  owner: Hex;
  spender: Hex;
  value: string;
  /** Signer of the transaction that emitted it, when known. */
  txFrom: Hex | null;
  /** True when that transaction also moved the owner's tokens (allowance decreased by a spend). */
  isSpendUpdate: boolean | null;
}

const MAX = (2n ** 256n - 1n).toString();

export interface OperativeApproval {
  grant: ApprovalLog;
  /** Approval events after the grant that were emitted by spends updating the allowance. */
  skippedUpdates: number;
}

/**
 * The approval that governs a spend: the latest Approval for (token, owner, spender) at or
 * before the spend, skipping allowance updates emitted by earlier spends so the result is
 * the grant itself (signed approve or permit).
 */
export function operativeApproval(approvals: ApprovalLog[], spendAt: Ref, spender: Hex): OperativeApproval | null {
  const candidates = approvals
    .filter((a) => a.spender === spender && cmpRef(a.at, spendAt) < 0)
    .sort((a, b) => cmpRef(b.at, a.at));
  let skipped = 0;
  for (const a of candidates) {
    if (a.isSpendUpdate === true) {
      skipped++;
      continue;
    }
    return { grant: a, skippedUpdates: skipped };
  }
  return null;
}

/**
 * Apply an archive allowance reading (allowance(owner, spender) at the block before the spend)
 * to an approval-enabled link. Consistent: allowance covered the amount. Inconsistent: it did not,
 * so the link is weakened. The link stays inferred either way: the event proves which spender
 * the allowance was for, not which call used it.
 */
export function withAllowanceCheck(rel: Relationship, allowanceBefore: bigint | null, amount: string, block: number): Relationship {
  if (allowanceBefore === null) {
    return { ...rel, verification: { source: "alchemy-archive", outcome: "unavailable", detail: "Archive allowance could not be read." } };
  }
  const covers = allowanceBefore >= BigInt(amount);
  const detail = covers
    ? `Archive state: allowance at block ${block} was ${allowanceBefore === 2n ** 256n - 1n ? "unlimited" : allowanceBefore.toString()}, covering the ${amount} moved.`
    : `Archive state: allowance at block ${block} was ${allowanceBefore.toString()}, below the ${amount} moved.`;
  return {
    ...rel,
    confidence: covers ? rel.confidence : "low",
    rationale: `${rel.rationale} ${detail}`,
    evidence: [...rel.evidence, { side: "this", ref: `archive:allowance@${block}`, note: `${detail.replace("Archive state: ", "")} (read via Alchemy)` }],
    verification: { source: "alchemy-archive", outcome: covers ? "consistent" : "inconsistent", detail },
  };
}

export function approvalEnabled(
  spend: AllowanceSpend,
  spendAt: Ref,
  op: OperativeApproval,
  tokenLabel: string,
): Relationship {
  const g = op.grant;
  const sameTx = g.at.block === spendAt.block && g.at.position === spendAt.position;
  const unlimited = g.value === MAX;
  const covers = unlimited || BigInt(g.value) >= BigInt(spend.amount);
  const ownerSigned = g.txFrom !== null && g.txFrom === g.owner;
  const confidence: Confidence = covers && (ownerSigned || sameTx || g.isSpendUpdate === false) ? "high" : "medium";
  const how = ownerSigned ? "an approval signed by the owner" : g.txFrom ? `an approval submitted by ${g.txFrom} (consistent with a signed permit)` : "an approval";
  return {
    id: `approval-enabled:${spend.token}:${spend.owner}:${g.spender}`,
    type: "approval-enabled",
    direction: "before",
    tx: g.tx,
    at: g.at,
    summary: `${sameTx ? "Earlier in this transaction, " : ""}${spend.owner} granted ${g.spender} ${unlimited ? "an unlimited" : "an"} allowance on ${tokenLabel}, which this transaction then spent`,
    provenance: "inferred",
    confidence,
    rationale:
      `Tokens left ${spend.owner}, an account without code, in a transaction that did not call the token, so a contract moved them under an allowance. ` +
      `The latest allowance for a participating spender is ${how}${unlimited ? " for an unlimited amount" : covers ? " covering the amount moved" : ", but its value is below the amount moved, so another allowance mechanism may be involved"}.` +
      (op.skippedUpdates ? ` ${op.skippedUpdates} later allowance update${op.skippedUpdates > 1 ? "s" : ""} emitted by intervening spends were skipped.` : ""),
    evidence: [
      { side: "related", ref: `log:${g.at.logIndex}`, note: `Approval(owner ${g.owner}, spender ${g.spender})` },
      { side: "this", ref: `log:${spend.logIndex}`, note: `Transfer out of ${spend.owner}` },
    ],
  };
}

/**
 * Forward link: the first later transaction that spent the owner's tokens through the approved
 * spender, provided no newer approval for the same spender superseded this one first.
 */
export function approvalUsed(
  grant: { at: Ref; token: Hex; owner: Hex; spender: Hex; logIndex: number },
  candidate: { tx: Hex; at: Ref; to: Hex | null; from: Hex; participants: Hex[]; transferLogIndex: number; amount: string },
  supersededAt: Ref | null,
  tokenLabel: string,
): Relationship | null {
  if (!before(grant.at, candidate.at)) return null;
  if (supersededAt && before(supersededAt, candidate.at)) return null;
  // A direct token.transfer by the owner is not an allowance spend. Any other movement out of an
  // account without code was executed by a contract under an allowance (the owner may have signed it).
  if (candidate.to === grant.token) return null;
  const spenderInvolved = candidate.to === grant.spender || candidate.from === grant.spender || candidate.participants.includes(grant.spender);
  if (!spenderInvolved) return null;
  return {
    id: `approval-used:${candidate.tx}:${grant.token}`,
    type: "approval-used",
    direction: "after",
    tx: candidate.tx,
    at: candidate.at,
    summary: `${grant.spender} later moved ${tokenLabel} out of ${grant.owner} under the allowance granted here`,
    provenance: "inferred",
    confidence: "high",
    rationale:
      "The first later transfer of this token out of the owner happened in a transaction that did not call the token directly, so a contract moved it under an allowance; the approved spender participated, and no newer approval for that spender came first.",
    evidence: [
      { side: "this", ref: `log:${grant.logIndex}`, note: `Approval to ${grant.spender}` },
      { side: "related", ref: `log:${candidate.transferLogIndex}`, note: `Transfer out of ${grant.owner}` },
    ],
  };
}

// ---------- pool state ----------

export type SwapDir = "0to1" | "1to0" | null;

export interface PoolTouch {
  tx: Hex;
  at: Ref;
  from: Hex;
  to: Hex | null;
  /** Pool key: address, plus pool id for V4 singleton pools. */
  pool: string;
  kind: "swap" | "liquidity";
  dir: SwapDir;
  label: string;
}

/** Direction from a decoded swap log's amounts (V2 inputs, V3 pool deltas, V4 swapper deltas). */
export function swapDirection(key: string, a: Record<string, string>): SwapDir {
  if (key === "v2.swap") {
    const in0 = BigInt(a.amount0In ?? "0"), in1 = BigInt(a.amount1In ?? "0");
    return in0 > 0n && in1 === 0n ? "0to1" : in1 > 0n && in0 === 0n ? "1to0" : null;
  }
  if (key === "v3.swap") {
    const n0 = (a.amount0 ?? "").startsWith("-"), n1 = (a.amount1 ?? "").startsWith("-");
    return !n0 && n1 ? "0to1" : n0 && !n1 ? "1to0" : null;
  }
  if (key === "v4.swap") {
    const n0 = (a.amount0 ?? "").startsWith("-"), n1 = (a.amount1 ?? "").startsWith("-");
    return n0 && !n1 ? "0to1" : n1 && !n0 ? "1to0" : null;
  }
  return null;
}

const MAX_PER_SIDE = 8;

export function poolStateRelationships(self: PoolTouch[], others: PoolTouch[]): Relationship[] {
  const out: Relationship[] = [];
  const selfPools = new Map<string, PoolTouch>();
  for (const s of self) if (!selfPools.has(s.pool)) selfPools.set(s.pool, s);
  for (const [pool, s] of selfPools) {
    const touches = others.filter((o) => o.pool === pool && o.tx !== s.tx);
    const earlier = touches.filter((o) => before(o.at, s.at)).sort((a, b) => cmpRef(b.at, a.at)).slice(0, MAX_PER_SIDE);
    const later = touches.filter((o) => before(s.at, o.at)).sort((a, b) => cmpRef(a.at, b.at)).slice(0, MAX_PER_SIDE);
    const seen = new Set<string>();
    // Distance in pool changes from this transaction (1 = adjacent). Only an adjacent change directly set
    // (or directly received) the state; earlier and later ones contributed through the changes between.
    const rank = new Map<string, number>();
    for (const list of [earlier, later]) {
      let n = 0;
      const txSeen = new Set<string>();
      for (const o of list) {
        if (txSeen.has(o.tx)) continue;
        txSeen.add(o.tx);
        rank.set(`${o.tx}|${list === earlier ? "before" : "after"}`, ++n);
      }
    }
    for (const o of [...earlier, ...later]) {
      const dir = before(o.at, s.at) ? "before" : "after";
      const k = `${o.tx}|${dir}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const d = rank.get(k) ?? 1;
      const what = o.kind === "swap" ? "swap" : "liquidity change";
      const between = d - 1;
      out.push({
        id: `pool-state:${pool}:${o.tx}`,
        type: dir === "before" ? "pool-state-before" : "pool-state-after",
        direction: dir,
        tx: o.tx,
        at: o.at,
        summary:
          d === 1
            ? dir === "before"
              ? `Previous ${what} in ${s.label}; this transaction executed against the pool state it left`
              : `Next ${what} in ${s.label} executed against the pool state this transaction left`
            : dir === "before"
              ? `Earlier ${what} in ${s.label} (${between} other pool change${between === 1 ? "" : "s"} in between); it shaped the state this transaction executed against only indirectly`
              : `Later ${what} in ${s.label} (${between} other pool change${between === 1 ? "" : "s"} in between); it depended on this transaction's changes only indirectly`,
        provenance: "derived",
        confidence: d === 1 ? "high" : "medium",
        rationale:
          (d === 1
            ? "Both transactions changed the same pool's state, adjacently, and their order is fixed on chain. In an AMM, each swap or liquidity change sets the state the next one executes against."
            : `Both transactions changed the same pool's state in a fixed on-chain order, but ${between} other change${between === 1 ? "" : "s"} to the pool happened in between, so the dependency is indirect.`) +
          " This establishes a state dependency, not intent.",
        evidence: [
          { side: "this", ref: `log:${s.at.logIndex}`, note: `${s.kind === "swap" ? "Swap" : "Liquidity"} event in this pool` },
          { side: "related", ref: `log:${o.at.logIndex}`, note: `${o.kind === "swap" ? "Swap" : "Liquidity"} event in the same pool` },
        ],
      });
    }

    // Sandwich pattern around this swap.
    if (s.kind === "swap" && s.dir) {
      const opposite = s.dir === "0to1" ? "1to0" : "0to1";
      // Same actor: the same signer, or the same called contract when that contract is not the one this
      // transaction also called. A shared router (most retail swaps go through one) would otherwise make
      // two unrelated users look like a single front-and-back actor.
      const sameActor = (f: PoolTouch, b: PoolTouch) => f.from === b.from || (f.to !== null && f.to === b.to && f.to !== s.to);
      const fronts = earlier.filter((o) => o.kind === "swap" && o.dir === s.dir && o.from !== s.from);
      const backs = later.filter((o) => o.kind === "swap" && o.dir === opposite && o.from !== s.from);
      for (const f of fronts) {
        const b = backs.find((x) => sameActor(f, x));
        if (!b) continue;
        out.push({
          id: `sandwich:${pool}:${f.tx}:${b.tx}`,
          type: "possible-sandwich",
          direction: "before",
          tx: f.tx,
          at: f.at,
          summary: `Possible sandwich in ${s.label}: the same actor swapped in the same direction just before this transaction and in the opposite direction just after (${b.tx.slice(0, 10)}…)`,
          provenance: "inferred",
          confidence: "medium",
          rationale:
            "Order and directions are verified from swap events. The pattern matches a sandwich, but profit and intent are not established. The actor match uses the signer, or a called contract other than the one this transaction used (a shared router is not treated as one actor).",
          evidence: [
            { side: "related", ref: `log:${f.at.logIndex}`, note: "Front swap, same direction" },
            { side: "this", ref: `log:${s.at.logIndex}`, note: "This swap" },
            { side: "related", ref: `tx:${b.tx}`, note: `Back swap in ${b.tx}, opposite direction` },
          ],
        });
        break;
      }
    }
  }
  return out;
}

// ---------- LP positions ----------

export interface PositionEvent {
  tx: Hex;
  at: Ref;
  kind: "mint" | "increase" | "decrease" | "collect" | "transfer";
}

export function positionRelationships(manager: Hex, tokenId: string, selfAt: Ref, events: PositionEvent[], selfTx: Hex): Relationship[] {
  const label: Record<PositionEvent["kind"], string> = {
    mint: "Position minted",
    increase: "Liquidity added",
    decrease: "Liquidity removed",
    collect: "Fees or tokens collected",
    transfer: "Position NFT transferred",
  };
  const byTx = new Map<string, PositionEvent>();
  for (const e of events) if (e.tx !== selfTx && !byTx.has(e.tx)) byTx.set(e.tx, e);
  return [...byTx.values()]
    .sort((a, b) => cmpRef(a.at, b.at))
    .slice(0, 20)
    .map((e) => ({
      id: `lp:${manager}:${tokenId}:${e.tx}`,
      type: "lp-position" as const,
      direction: before(e.at, selfAt) ? ("before" as const) : ("after" as const),
      tx: e.tx,
      at: e.at,
      summary: `${label[e.kind]} for the same liquidity position #${tokenId}`,
      provenance: "verified" as const,
      confidence: "high" as const,
      rationale: "Both transactions emitted events for the same position NFT id on the same position manager contract.",
      evidence: [{ side: "related" as const, ref: `log:${e.at.logIndex}`, note: `${label[e.kind]} (tokenId ${tokenId})` }],
    }));
}

// ---------- asset continuity ----------

export function assetLink(
  kind: "asset-inflow" | "asset-outflow",
  actor: Hex,
  tokenLabel: string,
  selfAmount: string,
  selfLogIndex: number,
  other: { tx: Hex; at: Ref; amount: string; counterparty: Hex },
): Relationship {
  const exact = other.amount === selfAmount;
  return {
    id: `${kind}:${other.tx}:${tokenLabel}`,
    type: kind,
    direction: kind === "asset-inflow" ? "before" : "after",
    tx: other.tx,
    at: other.at,
    summary:
      kind === "asset-inflow"
        ? `Most recent inflow of ${tokenLabel} to ${actor} before this transaction (from ${other.counterparty})${exact ? ", same amount" : ""}`
        : `Next outflow of ${tokenLabel} from ${actor} after this transaction (to ${other.counterparty})${exact ? ", same amount" : ""}`,
    provenance: "inferred",
    confidence: exact ? "medium" : "low",
    rationale:
      "Both transfers are verified and adjacent in the actor's history of this token. Tokens are fungible, so it cannot be proven that the same units moved on." +
      (exact ? " The amounts match exactly." : " The amounts differ."),
    evidence: [
      { side: "this", ref: `log:${selfLogIndex}`, note: kind === "asset-inflow" ? "Token spent here" : "Token received here" },
      { side: "related", ref: `log:${other.at.logIndex}`, note: kind === "asset-inflow" ? `Inflow from ${other.counterparty}` : `Outflow to ${other.counterparty}` },
    ],
  };
}
