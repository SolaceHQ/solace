import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { cache } from "@/lib/server/cache";
import { getRegistry, parseRegistry, resetRegistry } from "./registry";
import { REGISTRY_FIXTURE } from "../../../test-support/vitestRpc";

const live = readFileSync(REGISTRY_FIXTURE, "utf8");
const stub = (impl: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async () => impl()));

beforeEach(() => {
  cache.clear();
  resetRegistry();
});
afterEach(() => vi.unstubAllGlobals());

describe("official registry client", () => {
  it("uses the live registry and includes docs core tokens", async () => {
    stub(() => new Response(live, { headers: { "content-type": "application/json" } }));
    const r = await getRegistry("mainnet");
    expect(r.source).toBe("live");
    expect(r.tokens.filter((t) => t.kind === "core").map((t) => t.symbol)).toEqual(["WETH", "USDG"]);
    expect(r.tokens.filter((t) => t.kind === "stock-token")).toHaveLength(205);
    expect(r.tokens.every((t) => t.kind === "core" || t.source === "robinhood-registry")).toBe(true);
  });
  it("falls back to the dated snapshot when the registry is unreachable, and labels it", async () => {
    stub(() => {
      throw new TypeError("fetch failed");
    });
    const r = await getRegistry("mainnet");
    expect(r.source).toBe("snapshot");
    expect(r.error).toMatch(/unavailable/);
    expect(r.tokens.filter((t) => t.kind === "stock-token").every((t) => t.source === "robinhood-registry-snapshot")).toBe(true);
  });
  it("prefers the last good live copy over the snapshot after an outage", async () => {
    stub(() => new Response(live));
    await getRegistry("mainnet");
    cache.clear();
    stub(() => new Response("down", { status: 503 }));
    const r = await getRegistry("mainnet");
    expect(r.source).toBe("live-cached");
    expect(r.tokens.length).toBe(207);
  });
  it("rejects malformed entries instead of trusting them", () => {
    const payload = {
      assets: [
        { id: "0x01", tokenSymbol: "OK", tokenName: "Ok", deployments: [{ contractAddress: "0x" + "1".repeat(40), chainId: 4663 }], status: "ASSET_STATUS_ACTIVE" },
        { id: "not-hex", tokenSymbol: "BAD", tokenName: "x", deployments: [{ contractAddress: "0x" + "2".repeat(40), chainId: 4663 }] },
        { id: "0x02", tokenSymbol: "BAD2", tokenName: "x", deployments: [{ contractAddress: "0xnotanaddress", chainId: 4663 }] },
      ],
    };
    const r = parseRegistry(payload, 4663, "robinhood-registry");
    expect(r.tokens.map((t) => t.symbol)).toEqual(["OK"]);
    expect(r.rejected).toBe(2);
  });
  it("testnet has only the documented core token", async () => {
    stub(() => new Response(live));
    const r = await getRegistry("testnet");
    expect(r.tokens.map((t) => t.symbol)).toEqual(["WETH"]);
  });
});
