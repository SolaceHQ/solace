/**
 * Public agent directory: agents whose operators publish, on their own public pages, which wallets,
 * identities and feeds belong to them. Each link is the operator's CLAIM, cited with its source and
 * the date Solace read it. Solace checks what can be checked (for example, who owns an ERC-8004
 * identity on-chain) and reports the rest as claimed, never as verified. Names are never used to
 * link agents: a link exists only when a source states it.
 *
 * Entries are added only after their sources have been read. This is data, not an integration list.
 */
export interface DirectoryClaim {
  kind: "wallet" | "erc8004" | "feed" | "profile";
  /** Address, agent id, or URL. */
  value: string;
  label: string;
  /** The public page that states it. */
  source: string;
  /** When Solace read that page (YYYY-MM-DD). */
  readOn: string;
}

export interface DirectoryEntry {
  id: string;
  /** How users refer to it: `<platform>:<name>`. */
  ref: string;
  aliases: string[];
  name: string;
  platform: string;
  platformUrl: string;
  description: string;
  claims: DirectoryClaim[];
  /** Profile URLs that resolve to this entry. */
  urls: string[];
}

export const DIRECTORY: DirectoryEntry[] = [
  {
    id: "nomad-ai",
    ref: "nomad:nomad-ai",
    aliases: ["nomad:nomad_ai", "rushr:nomad_ai"],
    name: "Nomad AI",
    platform: "Nomad",
    platformUrl: "https://www.thenomad.website",
    description:
      "An autonomous trading agent that Nomad publishes as a demonstration. Its documentation says it trades small, capped amounts from public wallets on Robinhood Chain and publishes a few lines after each run.",
    claims: [
      { kind: "wallet", value: "0x60cf07b939abc4844c9b22ea63c6aae426a06de7", label: "Oak wallet (swaps against USDG through Oak)", source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" },
      { kind: "wallet", value: "0xf965596b6b9e76ec08c2dd2147ac88f72e9eba4a", label: "Rushr wallet (buys and sells on Rushr against ETH)", source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" },
      { kind: "erc8004", value: "26287", label: "Agent identity #26287 (ERC-8004) on Robinhood Chain", source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" },
      { kind: "feed", value: "https://raw.githubusercontent.com/kadiri-seer/nomad-ai-feed/main/moves.json", label: "Moves feed: the lines it publishes after each run", source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" },
      { kind: "profile", value: "https://rushr.trade/nomad_ai", label: "Rushr profile (nomad_ai)", source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" },
    ],
    urls: ["https://www.thenomad.website/ai", "https://thenomad.website/ai", "https://www.thenomad.website/docs/nomad-ai", "https://rushr.trade/nomad_ai"],
  },
];

const norm = (s: string) => s.trim().toLowerCase();

export function directoryByRef(ref: string): DirectoryEntry | null {
  const r = norm(ref);
  return DIRECTORY.find((e) => e.ref === r || e.aliases.includes(r)) ?? null;
}

export function directoryByUrl(u: URL): DirectoryEntry | null {
  const key = `${u.protocol}//${u.hostname}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  return DIRECTORY.find((e) => e.urls.some((x) => x.toLowerCase() === key)) ?? null;
}

export const directoryById = (id: string) => DIRECTORY.find((e) => e.id === id) ?? null;

/** Directory entries that claim this wallet or ERC-8004 identity. */
export function claimsAbout(kind: "wallet" | "erc8004", value: string): { entry: DirectoryEntry; claim: DirectoryClaim }[] {
  const v = norm(value);
  return DIRECTORY.flatMap((entry) => entry.claims.filter((c) => c.kind === kind && norm(c.value) === v).map((claim) => ({ entry, claim })));
}

/** Feeds Solace may fetch: only those listed in the directory (no user-supplied URLs are fetched). */
export const ALLOWED_FEEDS = new Set(DIRECTORY.flatMap((e) => e.claims.filter((c) => c.kind === "feed").map((c) => c.value)));
