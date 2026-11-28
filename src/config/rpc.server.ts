import "server-only";
import type { NetworkId } from "./chains";

/**
 * RPC endpoints. Server-side only: provider URLs often embed API keys.
 * Defaults are the public Robinhood Chain endpoints (verified by eth_chainId).
 * Override per network with SOLACE_RPC_URL_MAINNET / SOLACE_RPC_URL_TESTNET.
 */
export const RPC_ENDPOINTS: Record<NetworkId, { envVar: string; defaultUrl: string }> = {
  mainnet: { envVar: "SOLACE_RPC_URL_MAINNET", defaultUrl: "https://rpc.mainnet.chain.robinhood.com" },
  testnet: { envVar: "SOLACE_RPC_URL_TESTNET", defaultUrl: "https://rpc.testnet.chain.robinhood.com" },
};
