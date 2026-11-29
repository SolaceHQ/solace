/**
 * Robinhood Chain network configuration.
 *
 * Verified 2026-11-28:
 *  - Chain IDs 4663 (mainnet) / 46630 (testnet) and explorer hosts are listed in
 *    the official docs: https://docs.robinhood.com/chain/connecting/
 *  - RPC endpoints live in rpc.server.ts (server-only). rpc.mainnet.chain.robinhood.com and rpc.testnet.chain.robinhood.com answered
 *    eth_chainId with 0x1237 and 0xb626 respectively. The official docs recommend
 *    provider endpoints (Alchemy etc.) for production; override with env vars.
 *  - The public RPC does not expose debug_* or trace_* methods and limits
 *    eth_getLogs to 30,000 blocks per query and 10,000 results.
 *
 * Scope: Robinhood Chain only. The shape is network-keyed so additional
 * Robinhood Chain environments can be added without touching feature code.
 */
export type NetworkId = "mainnet" | "testnet";

export interface NetworkConfig {
  id: NetworkId;
  chainId: number;
  name: string;
  shortName: string;
  nativeSymbol: string;
  nativeDecimals: number;
  explorerUrl: string;
  explorerApiUrl: string;
  /** Max block span accepted by eth_getLogs on the default RPC. */
  maxLogBlockSpan: number;
  /**
   * Multicall3 (canonical deployment). Verified 2026-11-29 on both networks: eth_getCode returns the
   * standard 3,808-byte bytecode and getBlockNumber() executes. Used to read many view calls at once.
   */
  multicall3: `0x${string}`;
  docsUrl: string;
}

export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  mainnet: {
    id: "mainnet",
    chainId: 4663,
    name: "Robinhood Chain",
    shortName: "Mainnet",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    explorerUrl: "https://robinhoodchain.blockscout.com",
    explorerApiUrl: "https://robinhoodchain.blockscout.com/api/v2",
    maxLogBlockSpan: 30_000,
    multicall3: "0xca11bde05977b3631167028862be2a173976ca11",
    docsUrl: "https://docs.robinhood.com/chain/connecting/",
  },
  testnet: {
    id: "testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    shortName: "Testnet",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    explorerUrl: "https://explorer.testnet.chain.robinhood.com",
    explorerApiUrl: "https://explorer.testnet.chain.robinhood.com/api/v2",
    maxLogBlockSpan: 30_000,
    multicall3: "0xca11bde05977b3631167028862be2a173976ca11",
    docsUrl: "https://docs.robinhood.com/chain/connecting/",
  },
};

export const DEFAULT_NETWORK: NetworkId = "mainnet";
export const NETWORK_IDS = Object.keys(NETWORKS) as NetworkId[];

export function isNetworkId(v: unknown): v is NetworkId {
  return typeof v === "string" && v in NETWORKS;
}

export function explorerLink(
  network: NetworkId,
  kind: "tx" | "address" | "block" | "token",
  id: string,
): string {
  return `${NETWORKS[network].explorerUrl}/${kind}/${id}`;
}

/** Robinhood's public RPC hosts. Any other host is an operator override and is labelled as such in the UI. */
export const OFFICIAL_RPC_HOSTS: Record<NetworkId, string> = {
  mainnet: "rpc.mainnet.chain.robinhood.com",
  testnet: "rpc.testnet.chain.robinhood.com",
};

export function rpcSourceLabel(network: NetworkId, host: string): { official: boolean; label: string } {
  const official = host === OFFICIAL_RPC_HOSTS[network];
  return { official, label: official ? "Robinhood public RPC" : "Operator-configured RPC (not the Robinhood public endpoint)" };
}
