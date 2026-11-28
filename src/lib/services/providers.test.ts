/**
 * Indexed-provider service tests: the same pipelines as services.test.ts with the
 * optional Alchemy provider configured. Replayed from cassettes recorded against
 * Robinhood Chain mainnet (public RPC) and Alchemy's free tier.
 * Re-record with: SOLACE_RECORD=1 npx vitest run src/lib/services/providers.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { useCassette, type CassetteSession } from "../../../test-support/vitestRpc";
import { cache } from "@/lib/server/cache";
import { resetUpstreamBudget } from "@/lib/server/upstreamBudget";
import { resetRegistry } from "@/lib/tokens/registry";
import { resetAlchemyState } from "@/lib/chain/providers/alchemy";
import { reconstructTransaction } from "./transaction";
import { relatedTransactions } from "./related";
import { walletHistory } from "./history";
import { buildFlow } from "@/lib/flow/model";

const dir = join(__dirname, "__cassettes__");
const ENV = { ...process.env };
let session: CassetteSession | null = null;

beforeEach(() => {
  process.env.SOLACE_ALCHEMY_URL_MAINNET = "https://robinhood-mainnet.g.alchemy.com/v2";
  cache.clear();
  resetUpstreamBudget();
  resetRegistry();
  resetAlchemyState();
});
afterEach(() => {
  const misses = session?.misses ?? [];
  session?.save();
  session = null;
  process.env = { ...ENV };
  vi.unstubAllGlobals();
  expect(misses).toEqual([]);
});

describe("internal ETH reconstruction (Alchemy configured)", () => {
  it("adds internal ETH legs to a V4 native swap and matches the pool's ETH leg", async () => {
    session = useCassette(join(dir, "alchemy-v4swap.json"), "V4 native ETH swap with Alchemy internal transfers");
    const r = await reconstructTransaction("mainnet", "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69");
    const internal = r.transfers.filter((t) => t.internal);
    expect(internal.length).toBeGreaterThan(0);
    expect(internal.every((t) => t.kind === "native" && t.token === null && (t.provenance === "indexed" || t.provenance === "verified"))).toBe(true);
    expect(r.sources?.internalTransfers).toMatchObject({ status: "included", source: "alchemy" });
    // ETH leg is matched to an internal transfer but stays medium: indexed, not log-proven.
    expect(r.pools[0].confidence).toBe("medium");
    expect(r.pools[0].rationale).toMatch(/Alchemy/);
    const flow = buildFlow(r);
    expect(flow.rows.some((x) => x.kind === "internal")).toBe(true);
  });

  it("confirms internal transfers against archive balance deltas", async () => {
    session = useCassette(join(dir, "alchemy-crosscheck.json"), "Internal ETH to WETH, archive cross-check");
    const r = await reconstructTransaction("mainnet", "0x65853fb26439014d84cdb53b5229fd9a8e76053b0fe0e02c98b0a6bcdc9c4f59");
    const t = r.transfers.find((x) => x.internal && x.amount === "893265103210633542");
    expect(t?.internal?.crossCheck).toBe("confirmed");
    expect(t?.provenance).toBe("verified");
  });

  it("falls back to the public-RPC result when the provider is not configured", async () => {
    delete process.env.SOLACE_ALCHEMY_URL_MAINNET;
    session = useCassette(join(dir, "tx-v4swap.json"), "V4 native ETH swap");
    const r = await reconstructTransaction("mainnet", "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69");
    expect(r.transfers.some((t) => t.internal)).toBe(false);
    expect(r.sources?.internalTransfers).toMatchObject({ status: "unavailable", reason: "not-configured" });
    expect(r.interpretations[0].rationale).toMatch(/not observable/);
  });
});

describe("wallet history (Alchemy configured)", () => {
  it("pages historical transfers with indexed attribution", async () => {
    session = useCassette(join(dir, "alchemy-history.json"), "Wallet transfer history via Alchemy");
    const h = await walletHistory("mainnet", "0x6aba7b072bdaabb7f4c9dddc14a4ed141f2113f8", "out", null);
    expect(h.available).toBe(true);
    if (!h.available) return;
    expect(h.source).toBe("alchemy");
    expect(h.records.length).toBeGreaterThan(0);
    expect(h.records.every((x) => x.from === "0x6aba7b072bdaabb7f4c9dddc14a4ed141f2113f8")).toBe(true);
  });
  it("reports unavailable without a provider", async () => {
    delete process.env.SOLACE_ALCHEMY_URL_MAINNET;
    const h = await walletHistory("mainnet", "0x6aba7b072bdaabb7f4c9dddc14a4ed141f2113f8", "out", null);
    expect(h).toMatchObject({ available: false, reason: "not-configured" });
  });
});

describe("related transactions with archive state", () => {
  it("checks the enabling approval against the archive allowance", async () => {
    session = useCassette(join(dir, "alchemy-related-v3swap.json"), "Related: V3 two-hop swap with archive allowance check");
    const r = await relatedTransactions("mainnet", "0x6780a6f519cba9f789b3d444c6feeb0780bfdd9edc1a44a2eddf3b7b783a3266");
    const a = r.relationships.find((x) => x.type === "approval-enabled");
    expect(a?.verification?.outcome).toBe("consistent");
    expect(a?.confidence).toBe("high");
    expect(a?.evidence.some((e) => e.ref.startsWith("archive:allowance@"))).toBe(true);
  });
});
