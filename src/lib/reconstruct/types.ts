import type { NetworkId } from "@/config/chains";
import type { TokenIdentity } from "@/lib/tokens/identity";

/**
 * Provenance model. Every reconstructed fact carries one of these.
 * - verified:    read directly from Robinhood Chain via RPC.
 * - derived:     deterministic computation over verified data.
 * - inferred:    interpretation (e.g. protocol meaning). Always has evidence + confidence.
 * - indexed:     reported by a third-party index (e.g. Alchemy internal transfers) and not
 *                independently confirmed. Upgraded to verified when an on-chain cross-check matches.
 * - unavailable: the data source cannot provide it; shown explicitly, never guessed.
 */
export type Provenance = "verified" | "derived" | "inferred" | "indexed" | "unavailable";
export type Confidence = "high" | "medium" | "low";
export type Hex = `0x${string}`;

export interface Evidence {
  kind: "log" | "tx" | "receipt" | "code" | "call" | "transfer";
  /** e.g. "log:12", "tx.input", "receipt.status" */
  ref: string;
  note: string;
}

export interface TokenMeta {
  address: Hex;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  /** Token metadata is self-reported by the contract and not authoritative. */
  source: "contract-call";
  /** Official-identity verdict (Robinhood docs/registry + on-chain checks). Absent if not evaluated. */
  identity?: TokenIdentity;
}

export interface TokenRegistryInfo {
  source: "live" | "live-cached" | "snapshot";
  fetchedAt: string | null;
  snapshotDate: string;
  officialCount: number;
  error: string | null;
}

export interface DecodedArg {
  name: string;
  type: string;
  value: string;
}

export interface DecodedLog {
  index: number;
  address: Hex;
  topics: Hex[];
  data: Hex;
  event: { key: string; label: string; name: string; family: string } | null;
  args: DecodedArg[];
  /** Name-only identification from the signature database when the log is not fully decoded. */
  identified: string | null;
}

export type AssetKind = "native" | "erc20" | "erc721" | "erc1155";

export interface AssetTransfer {
  id: string;
  kind: AssetKind;
  /** Token contract; null for native ETH. */
  token: Hex | null;
  from: Hex;
  to: Hex;
  /** Raw integer amount as decimal string. 1 for ERC-721. */
  amount: string;
  tokenId: string | null;
  logIndex: number | null;
  /** mint: from zero address; burn: to zero address. */
  flag: "mint" | "burn" | null;
  /**
   * ERC-8056 scaled UI amount (Robinhood stock tokens): the share-denominated amount
   * reported by a TransferWithScaledUI event paired with this Transfer.
   */
  scaled: { amount: string; logIndex: number } | null;
  provenance: "verified" | "indexed";
  /** Present for internal ETH transfers reported by an indexed-data provider. */
  internal: {
    source: "alchemy";
    traceAddress: string | null;
    /** confirmed: archive balance deltas of both endpoints match all ETH movements in the block. */
    crossCheck: "confirmed" | "inconclusive" | "not-checked";
  } | null;
}

export interface NetChange {
  address: Hex;
  token: Hex | null;
  kind: AssetKind;
  tokenId: string | null;
  /** Signed decimal string. */
  delta: string;
  provenance: "derived";
}

/** delegated = EOA with an EIP-7702 delegation designator. */
export type EntityKind = "eoa" | "delegated" | "contract" | "unknown";

export interface Entity {
  address: Hex;
  kind: EntityKind;
  kindProvenance: "verified" | "unavailable";
  roles: string[];
  token: TokenMeta | null;
  /** Count of reconstructed transfers touching this entity. */
  transferCount: number;
}

export interface Interpretation {
  id: string;
  type:
    | "swap"
    | "multi-hop-swap"
    | "asset-exchange"
    | "token-transfer"
    | "native-transfer"
    | "nft-transfer"
    | "approval"
    | "wrap"
    | "unwrap"
    | "mint"
    | "burn"
    | "liquidity-add"
    | "liquidity-remove"
    | "contract-deployment"
    | "failed-execution"
    | "token-warning"
    | "contract-call";
  summary: string;
  confidence: Confidence;
  rationale: string;
  evidence: Evidence[];
}

export interface PoolInteraction {
  id: string;
  pool: Hex;
  protocol: "uniswap-v2" | "uniswap-v3" | "uniswap-v4";
  swapLogIndex: number;
  /** V4 pool id (bytes32) when applicable. */
  poolId: Hex | null;
  tokenIn: { token: Hex | null; amount: string; evidence: Evidence[] } | null;
  tokenOut: { token: Hex | null; amount: string; evidence: Evidence[] } | null;
  provenance: "inferred";
  confidence: Confidence;
  rationale: string;
}

export type StepKind = "origin" | "call" | "event" | "transfer" | "swap" | "outcome" | "fee";

export interface ExecutionStep {
  seq: number;
  kind: StepKind;
  title: string;
  detail: string;
  address: Hex | null;
  logIndex: number | null;
  provenance: Provenance;
  confidence?: Confidence;
  transferIds: string[];
}

export interface CallInfo {
  selector: Hex | null;
  inputSize: number;
  match: { name: string; signature: string; label: string } | null;
  args: DecodedArg[];
  /** Selector matches are inferred: selectors can collide. */
  provenance: "inferred" | "unavailable";
}

export interface TxReconstruction {
  schema: "solace.tx.v1";
  network: NetworkId;
  chainId: number;
  hash: Hex;
  status: "success" | "reverted";
  block: { number: number; hash: Hex; timestamp: number };
  position: number;
  from: Hex;
  to: Hex | null;
  contractCreated: Hex | null;
  nonce: number;
  value: string;
  type: number;
  fee: {
    gasUsed: string;
    gasLimit: string;
    effectiveGasPrice: string;
    feeWei: string;
    l1GasUsed: string | null;
  };
  call: CallInfo;
  logs: DecodedLog[];
  transfers: AssetTransfer[];
  netChanges: NetChange[];
  pools: PoolInteraction[];
  entities: Entity[];
  tokens: Record<string, TokenMeta>;
  steps: ExecutionStep[];
  interpretations: Interpretation[];
  limitations: string[];
  tokenRegistry: TokenRegistryInfo | null;
  /** Optional indexed-data sources used for this reconstruction, with fallback reasons. */
  sources: {
    internalTransfers:
      | { status: "included"; source: "alchemy"; count: number; confirmed: number; inconclusive: number }
      | { status: "unavailable"; reason: string; detail: string };
  } | null;
  /** confirmations = L2 blocks produced since inclusion. Not a finality measure; see /api/v1/finality. */
  source: { rpcHost: string; fetchedAt: string; confirmations: number };
}
