import { z } from "zod";
import { handle } from "@/lib/server/api";
import { identify } from "@/lib/discovery/identify";
import { claimsAbout, directoryById } from "@/lib/discovery/directory";
import { listConnectors } from "@/lib/discovery/connectors";

/**
 * Discovery: classify an identifier and say which sources would be consulted for it. Makes no upstream
 * call and stores nothing; starting an investigation happens in the workspace (/app/investigate).
 */
const KIND_SOURCES: Record<string, string[]> = {
  "evm-address": ["robinhood-chain", "directory", "nomad-onchain"],
  "nomad-agent": ["nomad-onchain", "robinhood-chain"],
  "evm-tx": ["robinhood-chain", "directory"],
  "erc8004-agent": ["erc8004", "robinhood-chain", "directory"],
  directory: ["directory", "erc8004", "robinhood-chain", "public-feed"],
  "workspace-ref": ["solace-sdk", "openhands"],
};

export async function GET(req: Request) {
  return handle(req, { cost: 1, maxUpstreamCalls: 0 }, async () => {
    const q = z.string().trim().min(1, "Give an identifier in ?q=").max(300).parse(new URL(req.url).searchParams.get("q") ?? "");
    const id = identify(q);
    // Without the Nomad connector its rows are absent, so it is never named as a source.
    const connectors = listConnectors();
    const entry = id.directoryId ? directoryById(id.directoryId) : null;
    const claims = id.kind === "evm-address" ? claimsAbout("wallet", id.value) : id.kind === "erc8004-agent" ? claimsAbout("erc8004", id.agentId!) : [];
    return {
      schema: "solace.discover.v1",
      identifier: id,
      sources: (KIND_SOURCES[id.kind] ?? []).map((c) => connectors.find((x) => x.id === c)).filter(Boolean),
      directory: entry
        ? { ref: entry.ref, name: entry.name, platform: entry.platform, claims: entry.claims }
        : claims.map(({ entry: e, claim }) => ({ ref: e.ref, name: e.name, platform: e.platform, claim })),
      investigate: id.kind === "unrecognised" || id.kind === "unsupported" ? null : `/app/investigate?q=${encodeURIComponent(q)}`,
      note: "Directory links are the operator's claims, cited; nothing is merged by name.",
    };
  });
}
