/**
 * Robinhood Chain transaction finality. Pure classifier.
 *
 * Stages are Robinhood's own (https://docs.robinhood.com/chain/transaction-finality/):
 *   soft       Sequencer accepted, ordered and executed the transaction (receipt exists).
 *   posted     The sequencer batch containing the block is posted to Ethereum (L1 Inbox).
 *   finalized  The L1 block containing that batch is finalized on Ethereum.
 *
 * Signals (Arbitrum Nitro, which Robinhood Chain runs on):
 *   - eth_getBlockByNumber("finalized"): latest L2 block whose batch is in a finalized L1 block.
 *   - eth_getBlockByNumber("safe"): latest L2 block whose batch is in a safe L1 block.
 *     https://docs.arbitrum.io/for-devs/troubleshooting-building
 *   - NodeInterface (0xC8) findBatchContainingBlock(n): reverts until a posted batch contains n;
 *     getL1Confirmations(hash): L1 confirmations of that batch.
 *     https://docs.arbitrum.io/build-decentralized-apps/nodeinterface/reference
 *
 * Finality is never inferred from L2 block counts or L1 confirmation counts.
 * When signals disagree (load-balanced RPC nodes can briefly differ), the lower stage wins.
 */
export type FinalityStage = "soft" | "posted" | "finalized";

export interface FinalityTags {
  /** null = tag unavailable from the RPC. */
  safe: number | null;
  finalized: number | null;
}

export interface BatchSignal {
  /** ok: a posted batch contains the block. no-batch: the RPC says none does yet. error: call failed. */
  status: "ok" | "no-batch" | "error";
  batch: string | null;
  l1Confirmations: string | null;
}

export interface FinalityStatus {
  schema: "solace.finality.v1";
  block: number;
  stage: FinalityStage | "unknown";
  /** Posted and the L1 block carrying the batch is already "safe" (two-thirds attested). */
  l1Safe: boolean;
  guarantee: string;
  evidence: { tags: FinalityTags; batch: BatchSignal };
  notes: string[];
}

export const STAGE_TEXT: Record<FinalityStage, { title: string; guarantee: string; typicalLatency: string }> = {
  soft: {
    title: "Soft confirmation",
    guarantee: "The sequencer has committed to the transaction's inclusion and ordering. Reversible only if the sequencer posts a batch with a different transaction order.",
    typicalLatency: "Sub-second",
  },
  posted: {
    title: "Posted to Ethereum",
    guarantee: "Ordering is fixed. The transaction can only be reorganized if Ethereum itself reorganizes.",
    typicalLatency: "Minutes",
  },
  finalized: {
    title: "Ethereum finality",
    guarantee: "Full finality. The transaction inherits Ethereum's security and is irreversible.",
    typicalLatency: "About 13 minutes after posting",
  },
};

export function classifyFinality(block: number, tags: FinalityTags, batch: BatchSignal): FinalityStatus {
  const notes: string[] = [];
  const byFinalizedTag = tags.finalized !== null && block <= tags.finalized;
  const bySafeTag = tags.safe !== null && block <= tags.safe;
  const posted = batch.status === "ok";

  let stage: FinalityStatus["stage"];
  let l1Safe = false;

  if ((byFinalizedTag || bySafeTag) && batch.status === "no-batch") {
    // Tags say the batch is on L1, NodeInterface says no batch: inconsistent node views.
    stage = "soft";
    notes.push("RPC signals disagree (block tag versus NodeInterface). Showing the lower stage until they agree.");
  } else if (byFinalizedTag) {
    stage = "finalized";
    l1Safe = true;
  } else if (bySafeTag) {
    stage = "posted";
    l1Safe = true;
  } else if (posted) {
    stage = "posted";
  } else if (batch.status === "no-batch") {
    stage = "soft";
  } else {
    stage = "unknown";
  }

  if (tags.safe === null || tags.finalized === null) notes.push("The RPC did not return the safe or finalized block tag.");
  if (batch.status === "error") notes.push("NodeInterface batch lookup failed.");
  if (tags.safe !== null && tags.finalized !== null && tags.finalized > tags.safe) notes.push("Finalized tag is ahead of the safe tag on this RPC response.");

  return {
    schema: "solace.finality.v1",
    block,
    stage,
    l1Safe,
    guarantee: stage === "unknown" ? "Finality could not be determined from the RPC. No guarantee is implied." : STAGE_TEXT[stage].guarantee,
    evidence: { tags, batch },
    notes,
  };
}
