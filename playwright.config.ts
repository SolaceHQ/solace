import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests run against a production build backed by a deterministic mock RPC
 * (e2e/mock-rpc.ts replaying e2e/cassettes/e2e.json). No live network is needed.
 * Re-record the cassette with: npm run e2e:record
 *
 * Several servers run from the same build:
 *  - PORT, with the SDK beta enabled (e2e/sdk.spec.ts and everything else);
 *  - FLAG_OFF_PORT, with SOLACE_INGEST_ENABLED unset (e2e/flag-off.spec.ts);
 *  - OPEN_PORT, configured like production: ingestion on, self-serve admission open, no allowlist (e2e/open-admission.spec.ts);
 *  - NOMAD_PORT, with the experimental Nomad connector on (e2e/nomad-on.spec.ts). Every other server has it
 *    off, as production does (e2e/nomad-off.spec.ts runs on PORT).
 */
const PORT = 3200;
const FLAG_OFF_PORT = 3201;
const OPEN_PORT = 3202;
const NOMAD_PORT = 3203;
const RPC = Number(process.env.MOCK_RPC_PORT) || 8545;

const SERVER_ENV = {
  SOLACE_RPC_URL_MAINNET: `http://127.0.0.1:${RPC}/mainnet`,
  SOLACE_RPC_URL_TESTNET: `http://127.0.0.1:${RPC}/testnet`,
  SOLACE_EXPLORER_API_URL_MAINNET: `http://127.0.0.1:${RPC}/explorer/mainnet`,
  SOLACE_EXPLORER_API_URL_TESTNET: `http://127.0.0.1:${RPC}/explorer/testnet`,
  SOLACE_TOKEN_REGISTRY_URL: `http://127.0.0.1:${RPC}/rhj/assets`,
  SOLACE_ALCHEMY_URL_MAINNET: `http://127.0.0.1:${RPC}/alchemy-mainnet`,
  SOLACE_RATE_CAPACITY: "100000",
  SOLACE_RATE_REFILL: "1000",
  SOLACE_UPSTREAM_RPS: "100000",
  SOLACE_UPSTREAM_BURST: "100000",
  // Anonymous workspaces: in-memory database, a throwaway encryption key, and the mock
  // OpenHands API on the mock server (http://127.0.0.1 allowed for tests only).
  SOLACE_DB: "memory",
  SOLACE_SECRET_KEY: "e2e-only-secret-key-not-used-anywhere-else-0000",
  SOLACE_ALLOW_LOCAL_AGENT_URL: "1",
  // The experimental Nomad connector is off unless a server sets it (production has it off).
  SOLACE_NOMAD_ENABLED: "",
};

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "off" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } }, testIgnore: /mobile\.spec|flag-off\.spec|open-admission\.spec|nomad-on\.spec/ },
    { name: "mobile", use: { ...devices["iPhone 13"], browserName: "chromium" }, testMatch: /mobile\.spec/ },
    { name: "flag-off", use: { viewport: { width: 1440, height: 900 }, baseURL: `http://127.0.0.1:${FLAG_OFF_PORT}` }, testMatch: /flag-off\.spec/ },
    { name: "open-admission", use: { viewport: { width: 1440, height: 900 }, baseURL: `http://127.0.0.1:${OPEN_PORT}` }, testMatch: /open-admission\.spec/ },
    { name: "nomad-on", use: { viewport: { width: 1440, height: 900 }, baseURL: `http://127.0.0.1:${NOMAD_PORT}` }, testMatch: /nomad-on\.spec/ },
  ],
  webServer: [
    {
      command: "npx tsx e2e/mock-rpc.ts",
      url: `http://127.0.0.1:${RPC}/__misses`,
      reuseExistingServer: false,
      env: { MOCK_RPC_PORT: String(RPC), E2E_RECORD: process.env.E2E_RECORD ?? "", NODE_USE_ENV_PROXY: process.env.E2E_RECORD === "1" ? "1" : "" },
    },
    {
      command: `npx next start -p ${PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${PORT}/pricing`,
      reuseExistingServer: false,
      timeout: 120_000,
      // SDK beta (e2e/sdk.spec.ts): ingestion on, every workspace invited. Never set in production.
      env: { ...SERVER_ENV, SOLACE_INGEST_ENABLED: "1", SOLACE_INGEST_WORKSPACES: "*" },
    },
    {
      command: `npx next start -p ${FLAG_OFF_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${FLAG_OFF_PORT}/pricing`,
      reuseExistingServer: false,
      timeout: 120_000,
      // Ingestion off: no SOLACE_INGEST_* variables at all.
      env: { ...SERVER_ENV, SOLACE_INGEST_ENABLED: "", SOLACE_INGEST_WORKSPACES: "" },
    },
    {
      command: `npx next start -p ${OPEN_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${OPEN_PORT}/pricing`,
      reuseExistingServer: false,
      timeout: 120_000,
      // As in production: ingestion on, self-serve admission open, nobody on the operator allowlist.
      env: { ...SERVER_ENV, SOLACE_INGEST_ENABLED: "1", SOLACE_INGEST_ADMISSION: "open", SOLACE_INGEST_WORKSPACES: "none" },
    },
    {
      command: `npx next start -p ${NOMAD_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${NOMAD_PORT}/pricing`,
      reuseExistingServer: false,
      timeout: 120_000,
      // The experimental Nomad connector on; otherwise as PORT.
      env: { ...SERVER_ENV, SOLACE_INGEST_ENABLED: "1", SOLACE_INGEST_WORKSPACES: "*", SOLACE_NOMAD_ENABLED: "1" },
    },
  ],
});
