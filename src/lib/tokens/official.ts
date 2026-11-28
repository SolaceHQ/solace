/**
 * Official token sources for Robinhood Chain.
 *
 * Core tokens are copied verbatim from Robinhood's documentation (retrieved 2026-11-28):
 *  - Mainnet WETH and USDG: https://docs.robinhood.com/chain/contracts/ ("Token Smart Contracts")
 *  - Testnet WETH: https://docs.robinhood.com/chain/protocol-contracts/ ("L2 Weth")
 * The docs list address and symbol only; names are the contracts' own on-chain name() values
 * (read 2026-11-28) and are used solely to detect same-name imitations.
 * Stock tokens come from Robinhood's asset registry API (the same endpoint the docs page
 * uses to render its live table): https://api.robinhood.com/rhj/assets
 */
import type { NetworkId } from "@/config/chains";
import type { Hex } from "@/lib/reconstruct/types";
import type { OfficialToken } from "./identity";

export const TOKEN_CONTRACTS_URL = "https://docs.robinhood.com/chain/contracts/";
export const PROTOCOL_CONTRACTS_URL = "https://docs.robinhood.com/chain/protocol-contracts/";
export const REGISTRY_URL = "https://api.robinhood.com/rhj/assets";
export const REGISTRY_DOCS_URL = "https://docs.robinhood.com/chain/stock-token-apis/";

const core = (address: string, symbol: string, name: string, sourceUrl: string): OfficialToken => ({
  address: address.toLowerCase() as Hex,
  symbol,
  name,
  kind: "core",
  source: "robinhood-docs",
  registryId: null,
  status: null,
  multiplier: null,
  sourceUrl,
});

export const CORE_TOKENS: Record<NetworkId, OfficialToken[]> = {
  mainnet: [
    core("0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", "WETH", "WETH", TOKEN_CONTRACTS_URL),
    core("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "USDG", "Global Dollar", TOKEN_CONTRACTS_URL),
  ],
  testnet: [core("0x7943e237c7F95DA44E0301572D358911207852Fa", "WETH", "WETH", PROTOCOL_CONTRACTS_URL)],
};
