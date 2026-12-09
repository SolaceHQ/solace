import "server-only";
import type { NetworkId } from "@/config/chains";
import { getBlockReceipts, getHead, hexToNum, type RpcBlock, type RpcLog, type RpcReceipt } from "@/lib/chain/reads";
import { rpc, rpcBatch } from "@/lib/chain/rpc";
import { decodeLog, argMap } from "@/lib/decode/logs";
import { KNOWN_EVENTS, TOPIC } from "@/lib/decode/signatures";
import { cache, TTL } from "@/lib/server/cache";
import { isDataSourceError } from "@/lib/chain/errors";
import type { DecodedLog, Hex, TxReconstruction } from "@/lib/reconstruct/types";
import { shortAddr } from "@/lib/reconstruct/transaction";
import {
  allowanceSpends,
  approvalEnabled,
  approvalUsed,
  withAllowanceCheck,
  assetLink,
  cmpRef,
  operativeApproval,
  poolStateRelationships,
  positionRelationships,
  swapDirection,
  type ApprovalLog,
  type PoolTouch,
  type PositionEvent,
  type Ref,
  type Relationship,
} from "@/lib/related/rules";
import { reconstructTransaction } from "./transaction";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { archiveStateSource } from "@/lib/chain/providers/resolve";
import { logError } from "@/lib/server/logError";

const allowanceAbi = parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]);

/** Permit2, listed on Robinhood's Protocol Contracts page; moves tokens under ERC-20 allowances granted to it. */
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
const NEIGHBOUR_BLOCKS = 4;
/** Address-filtered eth_getLogs span accepted by the public RPC (verified: 10,000,000). */
const ADDR_SPAN = 9_999_000;
const MAX_SPENDS = 3;
const MAX_GRANTS = 2;
const MAX_ASSET_TOKENS = 3;
/** Recent Approval events whose transaction is resolved, to tell a grant from allowance updates. */
const RESOLVE_APPROVALS = 8;
/**
 * Backward searches continue past the first ~10M-block window in further windows of the same size.
 * On Robinhood Chain (~126 ms blocks) 10M blocks is only about two weeks; unlimited approvals are often
 * older. Bounded so a search costs at most STEPS.length + EXTRA_BACK_WINDOWS log queries.
 */
const EXTRA_BACK_WINDOWS = 3;
const LOOKBACK_BLOCKS = ADDR_SPAN * (1 + EXTRA_BACK_WINDOWS);

const topic = (k: string) => KNOWN_EVENTS.find((e) => e.key === k)!.topic0;
const APPROVAL = topic("erc20.approval");
const PM_EVENTS = [topic("v3pm.increaseLiquidity"), topic("v3pm.decreaseLiquidity"), topic("v3pm.collect")];
const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}` as Hex;
const hex = (n: number) => `0x${n.toString(16)}`;
const lc = (s: string) => s.toLowerCase() as Hex;

export interface RelatedReport {
  schema: "solace.related.v1";
  network: NetworkId;
  hash: Hex;
  at: Ref;
  relationships: (Relationship & { timestamp: number | null })[];
  coverage: {
    neighbourBlocks: [number, number];
    lookbackBlocks: number;
    lookaheadBlocks: number;
    spendsChecked: number;
    grantsChecked: number;
    positionsChecked: number;
    assetTokensChecked: number;
  };
  limitations: string[];
}

async function logs(network: NetworkId, address: Hex, topics: (Hex | Hex[] | null)[], from: number, to: number): Promise<RpcLog[]> {
  if (to < from) return [];
  const key = `rel-logs:${network}:${address}:${JSON.stringify(topics)}:${from}:${to}`;
  return cache.wrap(key, TTL.short * 12, () => rpc<RpcLog[]>(network, "eth_getLogs", [{ fromBlock: hex(from), toBlock: hex(to), address, topics }]));
}

async function receipt(network: NetworkId, hash: Hex): Promise<(RpcReceipt & { from: Hex; to: Hex | null }) | null> {
  return cache.wrap(`rel-receipt:${network}:${hash}`, TTL.immutable, () => rpc<(RpcReceipt & { from: Hex; to: Hex | null }) | null>(network, "eth_getTransactionReceipt", [hash]));
}

const STEPS = [2_000, 50_000, 1_000_000, ADDR_SPAN];

/**
 * Nearest matching logs in one direction from an anchor block, searching expanding windows
 * (2k, 50k, 1M, ~10M blocks) and stopping at the first window with a match. Keeps result sets
 * small for very active accounts and stays under the RPC's 10,000-result cap.
 */
async function nearestLogs(
  network: NetworkId,
  address: Hex,
  topics: (Hex | Hex[] | null)[],
  anchor: number,
  head: number,
  dir: "back" | "fwd",
  keep: (l: RpcLog) => boolean,
): Promise<{ logs: RpcLog[]; searched: number; truncated: boolean }> {
  let searched = 0;
  // Expanding windows from the anchor, then (backward only) further contiguous ~10M-block windows.
  const windows: [number, number][] = STEPS.map((span) => (dir === "back" ? [Math.max(0, anchor - span), anchor] : [anchor, Math.min(head, anchor + span)]));
  if (dir === "back") for (let k = 1; k <= EXTRA_BACK_WINDOWS; k++) windows.push([Math.max(0, anchor - (k + 1) * ADDR_SPAN), anchor - k * ADDR_SPAN - 1]);
  for (const [from, to] of windows) {
    if (to < from || to < 0) break;
    let found: RpcLog[];
    try {
      found = await logs(network, address, topics, from, to);
    } catch (e) {
      if (e instanceof Error && "code" in e && (e as { code: string }).code === "RANGE_TOO_LARGE") return { logs: [], searched, truncated: true };
      throw e;
    }
    searched = dir === "back" ? anchor - from : to - anchor;
    const hits = found.filter(keep);
    if (hits.length) return { logs: hits, searched, truncated: false };
    if ((dir === "back" && from === 0) || (dir === "fwd" && to === head)) break;
  }
  return { logs: [], searched, truncated: false };
}

const refOf = (l: { blockNumber: string; transactionIndex: string; logIndex: string }): Ref => ({
  block: hexToNum(l.blockNumber),
  position: hexToNum(l.transactionIndex),
  logIndex: hexToNum(l.logIndex),
});

function poolTouches(tx: Hex, block: number, position: number, from: Hex, to: Hex | null, decoded: DecodedLog[], labelOf: (k: string) => string): PoolTouch[] {
  const out: PoolTouch[] = [];
  for (const l of decoded) {
    const k = l.event?.key;
    if (!k) continue;
    const isSwap = k === "v2.swap" || k === "v3.swap" || k === "v4.swap";
    const isLiq = k === "v2.mint" || k === "v2.burn" || k === "v3.mint" || k === "v3.burn" || k === "v4.modifyLiquidity";
    if (!isSwap && !isLiq) continue;
    const pool = k.startsWith("v4") ? `${l.address}|${l.topics[1]}` : l.address;
    out.push({
      tx,
      at: { block, position, logIndex: l.index },
      from,
      to,
      pool,
      kind: isSwap ? "swap" : "liquidity",
      dir: isSwap ? swapDirection(k, argMap(l)) : null,
      label: labelOf(pool),
    });
  }
  return out;
}

export async function relatedTransactions(network: NetworkId, hash: Hex): Promise<RelatedReport> {
  const r: TxReconstruction = await reconstructTransaction(network, hash);
  const head = await getHead(network);
  const B = r.block.number;
  const selfAt: Ref = { block: B, position: r.position, logIndex: -1 };
  const kinds = Object.fromEntries(r.entities.map((e) => [e.address, e.kind]));
  const tokenLabel = (t: Hex) => `${r.tokens[t]?.symbol ?? shortAddr(t)} (${t})`;
  const rels: Relationship[] = [];
  const limitations: string[] = [
    "Robinhood Chain's public RPC has no sender-and-nonce lookup, so a sender's previous and next transactions cannot be linked by nonce.",
    "Internal calls are not visible, so links are established only from event logs.",
    "Historical state (for example an allowance at a past block) is not available, so allowances are reconstructed from Approval events.",
  ];

  /**
   * Run one search. A failure (rate limit, timeout, request cap, or malformed provider data) becomes a
   * stated limitation instead of discarding every relationship already found by the other searches.
   */
  const attempt = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      if (!isDataSourceError(e)) logError(`[related] ${what}:`, e, "warn");
      const reason = isDataSourceError(e) ? e.message : "the data returned was not in the expected shape.";
      limitations.push(`Could not finish checking ${what}: ${reason} Related transactions of that kind may be missing.`);
    }
  };

  // ---- 1. Pool state dependencies within ±N blocks ----
  const poolLabel = (pool: string) => {
    const [addr, id] = pool.split("|");
    const p = r.pools.find((x) => x.pool === addr && (id ? x.poolId === id : true));
    const pair = p?.tokenIn && p?.tokenOut ? `${p.tokenIn.token ? (r.tokens[p.tokenIn.token]?.symbol ?? shortAddr(p.tokenIn.token)) : "ETH"}/${p.tokenOut.token ? (r.tokens[p.tokenOut.token]?.symbol ?? shortAddr(p.tokenOut.token)) : "ETH"}` : null;
    return `${id ? `V4 pool ${shortAddr(id)} in ${addr}` : `pool ${addr}`}${pair ? ` (${pair})` : ""}`;
  };
  const self = poolTouches(r.hash, B, r.position, r.from, r.to, r.logs, poolLabel);
  const lo = Math.max(0, B - NEIGHBOUR_BLOCKS);
  const hi = Math.min(head, B + NEIGHBOUR_BLOCKS);
  if (self.length) {
    const blocks = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    const receipts = await Promise.all(blocks.map((b) => getBlockReceipts(network, b).catch(() => null)));
    const others: PoolTouch[] = [];
    receipts.forEach((list, i) => {
      if (!list) {
        limitations.push(`Receipts for block ${blocks[i]} could not be read; pool dependencies there may be missing.`);
        return;
      }
      for (const rc of list as (RpcReceipt & { from: Hex; to: Hex | null })[]) {
        if (rc.transactionHash.toLowerCase() === r.hash || rc.status !== "0x1") continue;
        others.push(...poolTouches(lc(rc.transactionHash), blocks[i], hexToNum(rc.transactionIndex), lc(rc.from), rc.to ? lc(rc.to) : null, rc.logs.map(decodeLog), poolLabel));
      }
    });
    rels.push(...poolStateRelationships(self, others));
  }

  // ---- 2. Approvals that enabled spends in this transaction ----
  const erc20 = r.transfers.filter((t) => t.kind === "erc20" && t.token && t.logIndex !== null);
  const spends = allowanceSpends(
    r.to,
    erc20.map((t) => ({ token: t.token!, from: t.from, to: t.to, amount: t.amount, logIndex: t.logIndex! })),
    kinds,
  ).slice(0, MAX_SPENDS);
  const participants = new Set<Hex>([...(r.to ? [r.to] : []), PERMIT2, ...r.logs.map((l) => l.address), ...r.transfers.flatMap((t) => [t.from, t.to])]);
  for (const spend of spends) await attempt(`the approval behind the spend of ${tokenLabel(spend.token)} from ${spend.owner}`, async () => {
    const spendAt: Ref = { block: B, position: r.position, logIndex: spend.logIndex };
    let found: ReturnType<typeof operativeApproval> = null;
    // An Approval in THIS transaction, sent by someone other than the owner, is ambiguous: a relayed
    // signed permit, or the token recording the reduced allowance inside transferFrom (USDG and WETH on
    // mainnet do). Look for a grant in an earlier transaction first; use such an event only as a hedged
    // fallback (below), and never let it stop the search for the real grant.
    const ambiguousHere = r.from !== spend.owner;
    const search = await nearestLogs(network, spend.token, [APPROVAL, pad(spend.owner)], B, head, "back", (l) => {
      const spender = lc(`0x${l.topics[2]?.slice(-40) ?? ""}`);
      if (ambiguousHere && lc(l.transactionHash) === r.hash) return false;
      return l.topics.length === 3 && participants.has(spender) && cmpRef(refOf(l), spendAt) < 0;
    });
    const sameTx = ambiguousHere
      ? r.logs
          .filter((l) => l.event?.key === "erc20.approval" && l.address === spend.token && lc(argMap(l).owner) === spend.owner && participants.has(lc(argMap(l).spender)) && l.index < spend.logIndex)
          .sort((a, b) => b.index - a.index)[0]
      : undefined;
    const approvals: ApprovalLog[] = search.logs
      .map((l) => ({
        tx: lc(l.transactionHash),
        at: refOf(l),
        token: spend.token,
        owner: spend.owner,
        spender: lc(`0x${l.topics[2].slice(-40)}`),
        value: BigInt(l.data.slice(0, 66) || "0x0").toString(),
        txFrom: null as Hex | null,
        isSpendUpdate: null as boolean | null,
      }))
      .sort((a, b) => cmpRef(b.at, a.at));
    // Resolve signer and spend status for the most recent few. Approval events emitted by
    // intervening spends (allowance decrements) are skipped so the result is the grant itself.
    let updatesSeen = 0;
    for (const a of approvals.slice(0, RESOLVE_APPROVALS)) {
      if (a.tx === r.hash) {
        a.txFrom = r.from;
        a.isSpendUpdate = false;
      } else {
        const rc = await receipt(network, a.tx);
        a.txFrom = rc ? lc(rc.from) : null;
        a.isSpendUpdate = rc
          ? a.txFrom !== a.owner &&
            rc.logs.some((x) => x.topics[0] === TOPIC.transfer && x.address.toLowerCase() === spend.token && !!x.topics[1] && lc(`0x${x.topics[1].slice(-40)}`) === a.owner)
          : null;
      }
      if (a.isSpendUpdate !== true) {
        found = operativeApproval(approvals, spendAt, a.spender);
        break;
      }
      updatesSeen++;
    }
    if (search.truncated) limitations.push(`Approval history for ${tokenLabel(spend.token)} from ${spend.owner} exceeded the RPC result limit; the link may be incomplete.`);
    // Hedged same-transaction fallback only when no earlier Approval exists at all. If earlier ones exist
    // and were all allowance updates, this token evidently records one inside every transferFrom, so the
    // event here is almost certainly that too, and the limitation below says what was found instead.
    if (!found && sameTx && approvals.length === 0) {
      const a = argMap(sameTx);
      const spender = lc(a.spender);
      const rel: Relationship = {
        id: `approval-enabled:${spend.token}:${spend.owner}:${spender}`,
        type: "approval-enabled",
        direction: "before",
        tx: r.hash,
        at: { block: B, position: r.position, logIndex: sameTx.index },
        summary: `Earlier in this transaction, an Approval for ${spender} on ${tokenLabel(spend.token)} from ${spend.owner} was emitted before the spend`,
        provenance: "inferred",
        confidence: "medium",
        rationale:
          `This transaction was not sent by ${spend.owner}, so an Approval inside it is either a signed permit submitted on the owner's behalf, or the token recording the reduced allowance during this very spend (many tokens emit one inside transferFrom). ` +
          `No grant in an earlier transaction was found within the searched range, so which of the two it is cannot be told from logs alone.`,
        evidence: [
          { side: "this", ref: `log:${sameTx.index}`, note: `Approval(owner ${spend.owner}, spender ${spender})` },
          { side: "this", ref: `log:${spend.logIndex}`, note: `Transfer out of ${spend.owner}` },
        ],
      };
      rels.push(rel);
      return;
    }
    if (found) {
      let rel = approvalEnabled(spend, spendAt, found, tokenLabel(spend.token));
      const archive = archiveStateSource(network);
      if (archive) {
        const data = encodeFunctionData({ abi: allowanceAbi, functionName: "allowance", args: [spend.owner, found.grant.spender] });
        const res = await archive.call(spend.token, data, B - 1);
        let value: bigint | null = null;
        if (res.ok) {
          try {
            value = decodeFunctionResult({ abi: allowanceAbi, functionName: "allowance", data: res.data }) as bigint;
          } catch {
            value = null;
          }
        }
        rel = withAllowanceCheck(rel, value, spend.amount, B - 1);
      }
      rels.push(rel);
    }
    else if (approvals.length && updatesSeen)
      // Approvals were found, but the most recent ones are allowance updates emitted by earlier spends;
      // saying "no approval was found" would be false.
      limitations.push(
        `${approvals.length} Approval event${approvals.length === 1 ? "" : "s"} for ${tokenLabel(spend.token)} from ${spend.owner} to a participating spender ${approvals.length === 1 ? "was" : "were"} found, but the ${updatesSeen} most recent checked ${updatesSeen === 1 ? "is an allowance update" : "are allowance updates"} emitted by earlier spends, so the original grant was not identified.`,
      );
    else limitations.push(`No Approval was found within ${LOOKBACK_BLOCKS.toLocaleString("en-US")} blocks for the allowance spend of ${tokenLabel(spend.token)} from ${spend.owner} (it may be older, or granted through a signature-based mechanism such as Permit2).`);
  });

  // ---- 3. Approvals granted here that were used later ----
  // Only owners without code: for them, any non-direct transfer out is an allowance spend.
  const grants = r.logs
    .filter((l) => l.event?.key === "erc20.approval" && lc(argMap(l).owner) === r.from && kinds[r.from] === "eoa" && BigInt(argMap(l).value) > 0n)
    .slice(0, MAX_GRANTS);
  for (const g of grants) await attempt(`later uses of the approval granted at log ${g.index}`, async () => {
    const a = argMap(g);
    const owner = lc(a.owner), spender = lc(a.spender), token = g.address;
    const grantAt: Ref = { block: B, position: r.position, logIndex: g.index };
    const after = (l: RpcLog) => cmpRef(refOf(l), grantAt) > 0 && lc(l.transactionHash) !== r.hash;
    const outSearch = await nearestLogs(network, token, [TOPIC.transfer, pad(owner)], B, head, "fwd", after);
    if (outSearch.truncated) limitations.push(`Later transfers of ${tokenLabel(token)} out of ${owner} exceeded the RPC result limit; a later use of this approval may be missing.`);
    const outs = outSearch.logs;
    const horizon = outs.length ? Math.max(...outs.map((l) => hexToNum(l.blockNumber))) : B;
    const reapprovals = horizon > B || outs.length ? await logs(network, token, [APPROVAL, pad(owner), pad(spender)], B, horizon) : [];
    // Many tokens (on mainnet: USDG and WETH) emit an Approval inside transferFrom to record the reduced
    // allowance, just before the spend's Transfer. Those are allowance updates, not a new grant: an
    // Approval in a transaction that moved the owner's tokens must not count as superseding this grant,
    // or the genuine first use would be rejected. Every such transaction in [B, horizon] is in `outs`.
    const spendTxs = new Set(outs.map((l) => lc(l.transactionHash)));
    const superseded = reapprovals.filter((l) => !spendTxs.has(lc(l.transactionHash))).map(refOf).filter((x) => cmpRef(x, grantAt) > 0).sort(cmpRef)[0] ?? null;
    const candidates = outs.map((l) => ({ l, at: refOf(l) })).filter((c) => cmpRef(c.at, grantAt) > 0 && lc(c.l.transactionHash) !== r.hash).sort((x, y) => cmpRef(x.at, y.at)).slice(0, 3);
    for (const c of candidates) {
      const rc = await receipt(network, lc(c.l.transactionHash));
      if (!rc) continue;
      const rel = approvalUsed(
        { at: grantAt, token, owner, spender, logIndex: g.index },
        {
          tx: lc(c.l.transactionHash),
          at: c.at,
          to: rc.to ? lc(rc.to) : null,
          from: lc(rc.from),
          participants: rc.logs.flatMap((x) => [lc(x.address), ...x.topics.slice(1).filter((t) => t.startsWith("0x000000000000000000000000")).map((t) => lc(`0x${t.slice(-40)}`))]),
          transferLogIndex: c.at.logIndex,
          amount: BigInt(c.l.data.slice(0, 66) || "0x0").toString(),
        },
        superseded,
        tokenLabel(token),
      );
      if (rel) {
        rels.push(rel);
        break;
      }
    }
  });

  // ---- 4. Same LP position (V3-style position manager) ----
  const pmLog = r.logs.find((l) => l.event?.key === "v3pm.increaseLiquidity" || l.event?.key === "v3pm.decreaseLiquidity" || l.event?.key === "v3pm.collect");
  let positionsChecked = 0;
  if (pmLog) {
    positionsChecked = 1;
    const manager = pmLog.address;
    const idTopic = pmLog.topics[1];
    const windows: [number, number][] = [
      [Math.max(0, B - ADDR_SPAN), B],
      [B + 1, Math.min(head, B + ADDR_SPAN)],
    ];
    const found: RpcLog[] = [];
    try {
      for (const [f, t] of windows) {
        // One topic value per position: OR'ed topic values cap the range at 100,000 blocks (verified).
        for (const ev of PM_EVENTS) found.push(...(await logs(network, manager, [ev, idTopic], f, t)));
        found.push(...(await logs(network, manager, [TOPIC.transfer, null, null, idTopic], f, t)));
      }
    } catch {
      limitations.push("The liquidity position's event history could not be read in full.");
    }
    limitations.push(
      `Events for liquidity position #${BigInt(idTopic).toString()} were searched within ${ADDR_SPAN.toLocaleString("en-US")} blocks before and after this transaction only (about two weeks each way); older or later events are not linked.`,
    );
    const kindOf = (l: RpcLog): PositionEvent["kind"] =>
      l.topics[0] === PM_EVENTS[0] ? "increase" : l.topics[0] === PM_EVENTS[1] ? "decrease" : l.topics[0] === PM_EVENTS[2] ? "collect" : /^0x0+$/.test(l.topics[1]) ? "mint" : "transfer";
    const events: PositionEvent[] = found.map((l) => ({ tx: lc(l.transactionHash), at: refOf(l), kind: kindOf(l) }));
    rels.push(...positionRelationships(manager, BigInt(idTopic).toString(), selfAt, events, r.hash));
  }

  // ---- 5. Asset continuity for the executing actor ----
  const fungible = (a: Hex | null) => r.netChanges.filter((c) => c.address === a && c.kind === "erc20" && c.token);
  const actor = fungible(r.from).length ? r.from : r.to;
  const received = actor ? fungible(actor).filter((c) => !c.delta.startsWith("-")).slice(0, MAX_ASSET_TOKENS) : [];
  const spent = actor ? fungible(actor).filter((c) => c.delta.startsWith("-")).slice(0, MAX_ASSET_TOKENS) : [];
  if (actor) {
    for (const c of received)
      await attempt(`the next outflow of ${tokenLabel(c.token!)}`, async () => {
        const tok = c.token!;
        const selfLog = erc20.find((t) => t.token === tok && t.to === actor);
        const afterSelf = (l: RpcLog) => cmpRef(refOf(l), { ...selfAt, logIndex: Number.MAX_SAFE_INTEGER }) > 0;
        const search = await nearestLogs(network, tok, [TOPIC.transfer, pad(actor)], B, head, "fwd", afterSelf);
        if (search.truncated) limitations.push(`Later transfers of ${tokenLabel(tok)} out of ${actor} exceeded the RPC result limit; the next outflow could not be determined.`);
        const next = search.logs.map((l) => ({ l, at: refOf(l) })).sort((a, b) => cmpRef(a.at, b.at))[0];
        if (next && selfLog)
          rels.push(assetLink("asset-outflow", actor, tokenLabel(tok), selfLog.amount, selfLog.logIndex!, { tx: lc(next.l.transactionHash), at: next.at, amount: BigInt(next.l.data.slice(0, 66)).toString(), counterparty: lc(`0x${next.l.topics[2].slice(-40)}`) }));
      });
    for (const c of spent)
      await attempt(`the previous inflow of ${tokenLabel(c.token!)}`, async () => {
        const tok = c.token!;
        const selfLog = erc20.find((t) => t.token === tok && t.from === actor);
        const search = await nearestLogs(network, tok, [TOPIC.transfer, null, pad(actor)], B, head, "back", (l) => cmpRef(refOf(l), selfAt) < 0);
        if (search.truncated) limitations.push(`Earlier transfers of ${tokenLabel(tok)} into ${actor} exceeded the RPC result limit; the previous inflow could not be determined.`);
        const prev = search.logs.map((l) => ({ l, at: refOf(l) })).sort((a, b) => cmpRef(b.at, a.at))[0];
        if (prev && selfLog)
          rels.push(assetLink("asset-inflow", actor, tokenLabel(tok), selfLog.amount, selfLog.logIndex!, { tx: lc(prev.l.transactionHash), at: prev.at, amount: BigInt(prev.l.data.slice(0, 66)).toString(), counterparty: lc(`0x${prev.l.topics[1].slice(-40)}`) }));
      });
  }

  // ---- timestamps for linked blocks ----
  const dedup = new Map<string, Relationship>();
  for (const rel of rels) if (!dedup.has(rel.id)) dedup.set(rel.id, rel);
  const unique = [...dedup.values()].sort((a, b) => cmpRef(a.at, b.at));
  const blockNums = [...new Set(unique.map((x) => x.at.block))].slice(0, 20);
  const ts = new Map<number, number>();
  const missing = blockNums.filter((b) => {
    const hit = cache.get<number>(`ts:${network}:${b}`);
    if (hit !== undefined) ts.set(b, hit);
    return hit === undefined;
  });
  if (missing.length) {
    const res = await rpcBatch<RpcBlock | null>(network, missing.map((b) => ({ method: "eth_getBlockByNumber", params: [hex(b), false] })));
    missing.forEach((b, i) => {
      const x = res[i];
      if (x.ok && x.value) {
        const t = hexToNum(x.value.timestamp);
        ts.set(b, t);
        cache.set(`ts:${network}:${b}`, t, TTL.immutable);
      }
    });
  }

  return {
    schema: "solace.related.v1",
    network,
    hash: r.hash,
    at: selfAt,
    relationships: unique.map((x) => ({ ...x, timestamp: ts.get(x.at.block) ?? null })),
    coverage: {
      neighbourBlocks: [lo, hi],
      lookbackBlocks: Math.min(B, LOOKBACK_BLOCKS),
      lookaheadBlocks: Math.min(head - B, ADDR_SPAN),
      spendsChecked: spends.length,
      grantsChecked: grants.length,
      positionsChecked,
      assetTokensChecked: received.length + spent.length,
    },
    limitations,
  };
}
