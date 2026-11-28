import type { Hex } from "@/lib/reconstruct/types";

/** Where a piece of indexed data came from. Shown to users next to the data. */
export type DataSource = "public-rpc" | "alchemy";

export type TransferCategory = "external" | "internal" | "erc20" | "erc721" | "erc1155";

/** Provider-neutral transfer record. Raw integer amounts only; no floating point. */
export interface TransferRecord {
  uniqueId: string;
  hash: Hex;
  blockNumber: number;
  timestamp: number | null;
  category: TransferCategory;
  from: Hex;
  to: Hex | null;
  /** Token contract; null for native ETH (external and internal). */
  token: Hex | null;
  amount: string;
  tokenId: string | null;
  /** Position of an internal transfer in the call tree, as reported (e.g. "0_0_1_0"). */
  traceAddress: string | null;
}

export interface TransferPage {
  records: TransferRecord[];
  nextCursor: string | null;
}

/** Why an optional provider was not used for a request. Always reported, never hidden. */
export type FallbackReason = "not-configured" | "budget-exhausted" | "rate-limited" | "unavailable" | "malformed-response" | "circuit-open";

export type ProviderResult<T> = { ok: true; data: T; source: DataSource } | { ok: false; reason: FallbackReason; detail: string };

export interface TransferHistorySource {
  transfersFor(address: Hex, direction: "in" | "out", cursor: string | null, pageSize: number): Promise<ProviderResult<TransferPage>>;
  internalTransfersInBlock(block: number): Promise<ProviderResult<TransferRecord[]>>;
}

export interface ArchiveStateSource {
  call(to: Hex, data: Hex, block: number): Promise<ProviderResult<Hex>>;
  balance(address: Hex, block: number): Promise<ProviderResult<string>>;
}
