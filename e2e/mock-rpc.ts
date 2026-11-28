/**
 * Deterministic Robinhood Chain RPC for browser tests.
 *   replay (default): serves e2e/cassettes/e2e.json, never touches the network.
 *   record (E2E_RECORD=1): forwards misses to the live public RPC and saves them.
 * Chain head is pinned (see test-support/cassette.ts), so every page renders the same data on every run.
 * The explorer API is simulated as bot-protected (HTTP 403), matching what the mainnet
 * Blockscout API returns to server requests today.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyCassette, serveRpc, type Cassette, type NetworkKey } from "../test-support/cassette";

const PORT = Number(process.env.MOCK_RPC_PORT) || 8545;
const FILE = join(__dirname, "cassettes", "e2e.json");
const RECORD = process.env.E2E_RECORD === "1";
const UPSTREAM: Record<NetworkKey, string> = {
  mainnet: "https://rpc.mainnet.chain.robinhood.com",
  testnet: "https://rpc.testnet.chain.robinhood.com",
  // Optional indexed provider; recording relies on the environment proxy to inject the key.
  "alchemy-mainnet": "https://robinhood-mainnet.g.alchemy.com/v2",
};

const cassette: Cassette = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : emptyCassette("Playwright end-to-end suite");
const misses: string[] = [];
let dirty = false;
const save = () => {
  if (RECORD && dirty) {
    writeFileSync(FILE, JSON.stringify(cassette));
    dirty = false;
  }
};
setInterval(save, 2000).unref();
for (const sig of ["SIGINT", "SIGTERM", "exit"] as const) process.on(sig, () => (save(), sig !== "exit" && process.exit(0)));

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/__misses") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(misses));
    return;
  }
  if (url.pathname === "/rhj/assets") {
    // Official Robinhood asset registry, recorded 2026-11-28 (src/lib/tokens/__fixtures__/rhj-assets.json).
    res.writeHead(200, { "content-type": "application/json" }).end(readFileSync(join(__dirname, "..", "src", "lib", "tokens", "__fixtures__", "rhj-assets.json")));
    return;
  }
  if (url.pathname.startsWith("/explorer/")) {
    res.writeHead(403, { "content-type": "text/html" }).end("<html><title>Just a moment...</title></html>");
    return;
  }
  const network = url.pathname.slice(1) as NetworkKey;
  if (req.method !== "POST" || !(network in UPSTREAM)) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    const before = Object.keys(cassette.entries).length;
    const out = await serveRpc(JSON.parse(raw), {
      cassette,
      network,
      mode: RECORD ? "record" : "replay",
      upstream: async (b) =>
        (await fetch(UPSTREAM[network], { method: "POST", headers: { "content-type": "application/json", "user-agent": "solace-recorder/1.0" }, body: JSON.stringify(b) })).json(),
      onMiss: (k) => {
        misses.push(k);
        console.error(`[mock-rpc] miss ${k.slice(0, 160)}`);
      },
    });
    if (Object.keys(cassette.entries).length !== before) dirty = true;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: String(e) }));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`[mock-rpc] ${RECORD ? "recording" : "replaying"} on :${PORT}`));
