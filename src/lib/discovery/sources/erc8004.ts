import "server-only";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import type { NetworkId } from "@/config/chains";
import { rpc, rpcBatch } from "@/lib/chain/rpc";
import { safeText } from "@/lib/agents/adapters/spans";

/**
 * ERC-8004 ("Trustless Agents") Identity Registry reads: who owns an agent identity, its registration
 * file (agentURI), and its declared agent wallet where the registry version provides one. Read-only
 * eth_call against the chain's public RPC. Registration files given inline (data: URIs) are parsed;
 * remote ones (https:, ipfs:) are not fetched and are reported as unavailable.
 */
const ABI = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
]);

export interface Registration {
  type: string | null;
  name: string | null;
  description: string | null;
  active: boolean | null;
  services: { name: string; endpoint: string }[];
  registrations: { agentId: string; agentRegistry: string }[];
  tags: string[];
}

export type Erc8004Result =
  | { ok: true; owner: string; uri: string | null; uriScheme: string | null; registration: Registration | null; registrationNote: string | null; agentWallet: string | null }
  | { ok: false; reason: "no-registry" | "not-found" | "error"; detail: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown, max = 300) => (typeof v === "string" ? safeText(v, max) : null);

export function parseRegistration(json: unknown): Registration {
  const o = obj(json);
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map(obj) : []);
  return {
    type: s(o.type),
    name: s(o.name, 120),
    description: s(o.description, 500),
    active: typeof o.active === "boolean" ? o.active : null,
    services: list(o.services ?? o.endpoints).map((x) => ({ name: s(x.name, 60) ?? "service", endpoint: s(x.endpoint, 300) ?? "" })).filter((x) => x.endpoint),
    registrations: list(o.registrations).map((x) => ({ agentId: String(x.agentId ?? ""), agentRegistry: s(x.agentRegistry, 120) ?? "" })),
    tags: Array.isArray(o.tags) ? o.tags.slice(0, 20).map((t) => s(t, 60)).filter((t): t is string => !!t) : [],
  };
}

export function decodeDataUri(uri: string): unknown {
  const m = /^data:application\/json(;base64)?,(.*)$/is.exec(uri);
  if (!m) return null;
  // Registration files are small; a larger one is not parsed (a contract can return any amount of data).
  if (m[2].length > MAX_REGISTRATION_CHARS) throw new Error(`The inline registration file is larger than ${MAX_REGISTRATION_CHARS / 1000} KB and was not read.`);
  const body = m[1] ? Buffer.from(m[2], "base64").toString("utf8") : decodeURIComponent(m[2]);
  return JSON.parse(body);
}

export async function resolveErc8004(network: NetworkId, registry: string, agentId: string): Promise<Erc8004Result> {
  const id = BigInt(agentId);
  const call = (functionName: "ownerOf" | "tokenURI" | "getAgentWallet") => ({ method: "eth_call", params: [{ to: registry, data: encodeFunctionData({ abi: ABI, functionName, args: [id] }) }, "latest"] });
  const [code, owner, uri, wallet] = await rpcBatch<string>(network, [{ method: "eth_getCode", params: [registry, "latest"] }, call("ownerOf"), call("tokenURI"), call("getAgentWallet")]);
  if (!code.ok) return { ok: false, reason: "error", detail: "The chain's RPC did not answer." };
  if (!code.value || code.value === "0x") return { ok: false, reason: "no-registry", detail: `There is no contract at ${registry} on this chain.` };
  if (!owner.ok || !owner.value || owner.value === "0x") return { ok: false, reason: "not-found", detail: `The registry has no agent #${agentId} (ownerOf reverted).` };
  const ownerAddr = (decodeFunctionResult({ abi: ABI, functionName: "ownerOf", data: owner.value as Hex }) as string).toLowerCase();
  let uriStr: string | null = null;
  if (uri.ok && uri.value && uri.value !== "0x") {
    try {
      uriStr = decodeFunctionResult({ abi: ABI, functionName: "tokenURI", data: uri.value as Hex }) as string;
    } catch {
      uriStr = null;
    }
  }
  let agentWallet: string | null = null;
  if (wallet.ok && wallet.value && wallet.value.length >= 66) {
    try {
      const w = (decodeFunctionResult({ abi: ABI, functionName: "getAgentWallet", data: wallet.value as Hex }) as string).toLowerCase();
      agentWallet = /^0x0{40}$/.test(w) ? null : w;
    } catch {
      agentWallet = null;
    }
  }
  let registration: Registration | null = null;
  let registrationNote: string | null = null;
  const scheme = uriStr ? (/^([a-z][a-z0-9+.-]*):/i.exec(uriStr)?.[1]?.toLowerCase() ?? null) : null;
  if (!uriStr) registrationNote = "The identity has no registration file (agentURI).";
  else if (scheme === "data") {
    try {
      registration = parseRegistration(decodeDataUri(uriStr));
    } catch (e) {
      registrationNote = e instanceof SyntaxError || !(e instanceof Error) ? "The inline registration file is not valid JSON." : e.message;
    }
  } else registrationNote = `The registration file is hosted at a ${scheme ?? "remote"} URI. Solace does not fetch remote registration files yet.`;
  return { ok: true, owner: ownerAddr, uri: uriStr && scheme === "data" ? "data: (inline JSON)" : s(uriStr), uriScheme: scheme, registration, registrationNote, agentWallet };
}

/** ERC-721 Transfer(from, to, tokenId): the registry mints (from = 0) and moves identities with it. */
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** The public RPC allows 10,000,000 blocks per eth_getLogs query when it is filtered by contract address. */
const LOG_SPAN = 10_000_000;
const MAX_QUERIES = 40;
const MAX_REGISTRATION_CHARS = 256_000;

export interface IdentityTransfer {
  txHash: string;
  block: number;
  from: string;
  to: string;
  kind: "registered" | "transferred";
}

/**
 * The identity's ownership history from the registry's own Transfer events, over the whole chain
 * (address-filtered, so the RPC allows wide ranges). Newest first. Verified from event logs.
 */
export async function identityHistory(network: NetworkId, registry: string, agentId: string): Promise<IdentityTransfer[]> {
  const head = parseInt(await rpc<string>(network, "eth_blockNumber"), 16);
  const topic = `0x${BigInt(agentId).toString(16).padStart(64, "0")}`;
  const out: IdentityTransfer[] = [];
  for (let hi = head, q = 0; hi >= 0 && q < MAX_QUERIES; hi -= LOG_SPAN, q++) {
    const lo = Math.max(0, hi - LOG_SPAN + 1);
    const logs = await rpc<{ transactionHash: string; blockNumber: string; topics: string[] }[]>(network, "eth_getLogs", [
      { address: registry, fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}`, topics: [TRANSFER, null, null, topic] },
    ]);
    for (const l of logs.reverse()) {
      const from = `0x${l.topics[1].slice(26)}`.toLowerCase();
      out.push({ txHash: l.transactionHash.toLowerCase(), block: parseInt(l.blockNumber, 16), from, to: `0x${l.topics[2].slice(26)}`.toLowerCase(), kind: /^0x0{40}$/.test(from) ? "registered" : "transferred" });
    }
    if (out.some((t) => t.kind === "registered")) break; // nothing about this identity before its mint
  }
  return out;
}
