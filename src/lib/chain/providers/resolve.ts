import "server-only";
import type { NetworkId } from "@/config/chains";
import { alchemyArchiveState, alchemyStatus, alchemyTransferHistory } from "./alchemy";
import type { ArchiveStateSource, ProviderResult, TransferHistorySource } from "./types";

/**
 * Capability resolver. Feature code asks for a capability, never for a vendor.
 * Returns null when no optional provider is configured; callers then use the
 * public RPC path and report reduced coverage with the reason.
 */
export function transferHistorySource(network: NetworkId, head: number): TransferHistorySource | null {
  return alchemyTransferHistory(network, head);
}

export function archiveStateSource(network: NetworkId): ArchiveStateSource | null {
  return alchemyArchiveState(network);
}

export function providerStatus(network: NetworkId) {
  return { alchemy: alchemyStatus(network) };
}

export const NOT_CONFIGURED = { ok: false, reason: "not-configured", detail: "No indexed-data provider is configured; using the public RPC only." } as const satisfies ProviderResult<never>;

export const FALLBACK_TEXT: Record<string, string> = {
  "not-configured": "No indexed-data provider is configured.",
  "budget-exhausted": "The provider's compute-unit budget for this period is used up.",
  "rate-limited": "The provider is rate limiting requests.",
  unavailable: "The provider could not serve this request.",
  "malformed-response": "The provider returned data that failed validation, so it was discarded.",
  "circuit-open": "The provider is paused after repeated failures.",
};
