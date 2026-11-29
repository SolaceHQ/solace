import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { emptyCassette, serveRpc, type Cassette, type NetworkKey } from "./cassette";

export const REGISTRY_FIXTURE = fileURLToPath(new URL("../src/lib/tokens/__fixtures__/rhj-assets.json", import.meta.url));

const RPC_HOSTS: Record<string, NetworkKey> = {
  "rpc.mainnet.chain.robinhood.com": "mainnet",
  "rpc.testnet.chain.robinhood.com": "testnet",
  // Optional indexed provider. Recording relies on the environment proxy to inject the key.
  "robinhood-mainnet.g.alchemy.com": "alchemy-mainnet",
};

export interface CassetteSession {
  cassette: Cassette;
  misses: string[];
  /** Upstream JSON-RPC calls served (batch items counted individually). */
  calls: { method: string }[];
  save: () => void;
}

/**
 * Stub global fetch with a cassette. Replays by default; set SOLACE_RECORD=1 (or delete
 * the file) to record from the live public RPC. Recording needs network access.
 */
export function useCassette(file: string, description: string): CassetteSession {
  const record = process.env.SOLACE_RECORD === "1" || !existsSync(file);
  const cassette: Cassette = record ? emptyCassette(description) : JSON.parse(readFileSync(file, "utf8"));
  const misses: string[] = [];
  const calls: { method: string }[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.robinhood.com" && url.pathname === "/rhj/assets") {
      // Recorded verbatim (trimmed to used fields) from Robinhood's official asset registry.
      return new Response(readFileSync(REGISTRY_FIXTURE, "utf8"), { status: 200, headers: { "content-type": "application/json" } });
    }
    const network = RPC_HOSTS[url.host];
    if (!network) throw new Error(`Unexpected network access in test: ${url.host}`);
    const body = JSON.parse(String(init?.body));
    for (const b of Array.isArray(body) ? body : [body]) calls.push({ method: b.method });
    const res = await serveRpc(body, {
      cassette,
      network,
      mode: record ? "record" : "replay",
      upstream: async (b) =>
        (await realFetch(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "solace-recorder/1.0" }, body: JSON.stringify(b) })).json(),
      onMiss: (k) => misses.push(k),
    });
    return new Response(JSON.stringify(res), { status: 200, headers: { "content-type": "application/json" } });
  });
  return {
    cassette,
    misses,
    calls,
    save: () => {
      if (!record) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(cassette));
    },
  };
}
