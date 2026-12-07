/**
 * Universal identifier classification. Pure. Turns what a user typed or pasted into a typed reference
 * that the discovery layer knows how to resolve, or says why it cannot. Nothing is looked up here.
 *
 * Recognised:
 *  - EVM addresses (an agent's wallet or contract) and transaction hashes, also inside explorer URLs;
 *  - ERC-8004 agent identities: `erc8004:<agentId>` (Robinhood Chain mainnet registry) or the
 *    standard's registry form `eip155:<chainId>:<registryAddress>:<agentId>`;
 *  - Nomad agent tokens: `nomad:agent:<tokenId>` or `eip155:4663:<NomadAgents contract>:<tokenId>`;
 *  - entries of the public agent directory: `<platform>:<agent>` (e.g. `nomad:nomad-ai`) or its profile URL;
 *  - anything else that looks like an id is tried as a reference in the user's own workspace (an SDK
 *    run id or an OpenHands conversation id).
 */
import type { NetworkId } from "@/config/chains";
import { directoryByRef, directoryByUrl } from "./directory";
import { NOMAD } from "./sources/nomadDecode";
import { nomadEnabled } from "./nomadFlag";

export type IdentifierKind = "evm-address" | "evm-tx" | "erc8004-agent" | "nomad-agent" | "directory" | "workspace-ref" | "unsupported" | "unrecognised";

export interface Identifier {
  kind: IdentifierKind;
  /** Canonical form (addresses and hashes lowercase). */
  value: string;
  /** What was typed, trimmed. */
  input: string;
  network?: NetworkId;
  /** ERC-8004 agent id, or a Nomad agent token id. */
  agentId?: string;
  registry?: string;
  directoryId?: string;
  /** Why it cannot be resolved (unsupported / unrecognised). */
  reason?: string;
}

/** The ERC-8004 Identity Registry: the same address on every mainnet (CREATE2), verified on Robinhood Chain on 2026-12-05. */
export const ERC8004_IDENTITY_REGISTRY = "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432";
/** The official Identity Registry deployments (github.com/erc-8004/erc-8004-contracts), per network. */
export const ERC8004_REGISTRIES: Record<string, string> = { mainnet: ERC8004_IDENTITY_REGISTRY, testnet: "0x8004a818bfb912233c491871b3d84c89a494bd9e" };
const CHAIN_NETWORK: Record<string, NetworkId> = { "4663": "mainnet", "46630": "testnet" };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

export function identify(raw: string): Identifier {
  const input = raw.trim().slice(0, 300);
  if (!input) return { kind: "unrecognised", value: "", input, reason: "Enter an identifier." };

  // URLs: explorer links and directory profile URLs only. Other URLs are not fetched.
  if (/^https?:\/\//i.test(input)) {
    let u: URL;
    try {
      u = new URL(input);
    } catch {
      return { kind: "unrecognised", value: input, input, reason: "That URL does not parse." };
    }
    const dir = directoryByUrl(u);
    if (dir) return { kind: "directory", value: dir.ref, input, directoryId: dir.id };
    const m = /\/(address|tx)\/(0x[0-9a-fA-F]+)/.exec(u.pathname);
    if (m && /blockscout|explorer/.test(u.hostname)) {
      const id = identify(m[2]);
      if (id.kind === "evm-address" || id.kind === "evm-tx") return { ...id, input, network: /testnet/.test(u.hostname) ? "testnet" : "mainnet" };
    }
    return { kind: "unsupported", value: input, input, reason: "Solace reads only explorer links (address or transaction) and agent profile URLs from its directory. Other web pages are not fetched." };
  }

  if (ADDRESS.test(input)) return { kind: "evm-address", value: input.toLowerCase(), input, network: "mainnet" };
  if (HASH.test(input)) return { kind: "evm-tx", value: input.toLowerCase(), input, network: "mainnet" };

  const short = /^(?:erc-?8004|8004)[:#\s]\s*#?(\d{1,30})$/i.exec(input);
  if (short) return { kind: "erc8004-agent", value: `eip155:4663:${ERC8004_IDENTITY_REGISTRY}:${BigInt(short[1])}`, input, network: "mainnet", agentId: BigInt(short[1]).toString(), registry: ERC8004_IDENTITY_REGISTRY };
  // The Nomad forms exist only with the experimental connector enabled; off, they fall through as before.
  const nomadOn = nomadEnabled();
  const nomad = nomadOn ? /^nomad:agent:#?(\d{1,30})$/i.exec(input) : null;
  if (nomad) return nomadAgent(BigInt(nomad[1]).toString(), input);
  const caip = /^eip155:(\d{1,12}):(0x[0-9a-fA-F]{40}):(\d{1,30})$/i.exec(input);
  if (nomadOn && caip && caip[1] === String(NOMAD.chainId) && caip[2].toLowerCase() === NOMAD.agents) return nomadAgent(BigInt(caip[3]).toString(), input);
  if (caip) {
    const network = CHAIN_NETWORK[caip[1]];
    if (!network) return { kind: "unsupported", value: input, input, reason: `ERC-8004 identities on chain ${caip[1]} are not supported yet: Solace reads Robinhood Chain (4663, and testnet 46630).` };
    // Only the official Identity Registry: any contract can answer ownerOf/tokenURI, so an unknown
    // address would let a contract author make Solace report an identity as verified.
    if (caip[2].toLowerCase() !== ERC8004_REGISTRIES[network])
      return { kind: "unsupported", value: input, input, reason: `${caip[2]} on chain ${caip[1]} is not a known ERC-8004 Identity Registry. Solace reads the official registry only (${ERC8004_REGISTRIES[network]} on this chain).` };
    return { kind: "erc8004-agent", value: `eip155:${caip[1]}:${caip[2].toLowerCase()}:${BigInt(caip[3])}`, input, network, agentId: BigInt(caip[3]).toString(), registry: caip[2].toLowerCase() };
  }

  const dir = directoryByRef(input);
  if (dir) return { kind: "directory", value: dir.ref, input, directoryId: dir.id };

  if (/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input)) return { kind: "workspace-ref", value: input, input };
  return { kind: "unrecognised", value: input, input, reason: `Solace does not recognise this identifier. Try a wallet address, a transaction hash, an ERC-8004 agent id (erc8004:<id>), ${nomadOn ? "a Nomad agent token (nomad:agent:<id>), " : ""}a directory agent (such as nomad:nomad-ai), or an SDK run or OpenHands conversation id from this workspace.` };
}

function nomadAgent(tokenId: string, input: string): Identifier {
  if (BigInt(tokenId) === 0n) return { kind: "unrecognised", value: input, input, reason: "Nomad agent tokens are numbered from 1." };
  return { kind: "nomad-agent", value: `eip155:${NOMAD.chainId}:${NOMAD.agents}:${tokenId}`, input, network: "mainnet", agentId: tokenId, registry: NOMAD.agents };
}
