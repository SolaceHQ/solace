/**
 * Token identity tests on real data:
 *  - rhj-assets.json: Robinhood's official asset registry (recorded 2026-11-28)
 *  - mainnet-token-scan.json: 892 tokens active on mainnet with their on-chain symbol()/name()
 */
import { describe, expect, it } from "vitest";
import registryFixture from "./__fixtures__/rhj-assets.json";
import scan from "./__fixtures__/mainnet-token-scan.json";
import { buildIndex, classifyToken, skeleton, symbolKey } from "./identity";
import { parseRegistry } from "./registry";
import { CORE_TOKENS } from "./official";
import type { Hex } from "@/lib/reconstruct/types";

const stock = parseRegistry(registryFixture, 4663, "robinhood-registry").tokens;
const idx = buildIndex([...CORE_TOKENS.mainnet, ...stock]);
const scanned = scan.tokens as Record<string, { symbol: string | null; name: string | null; transfers: number }>;
const classify = (a: string, symbol: string | null, name: string | null, uid?: string | null) => classifyToken(a as Hex, { symbol, name, uid }, idx);

const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const NVDA_UID = "0x00000000000000000000000000000000915f477416294f5099a5e0e09f327ce5";

describe("official tokens", () => {
  it("registry fixture yields 205 mainnet stock tokens, none for testnet", () => {
    expect(stock).toHaveLength(205);
    expect(parseRegistry(registryFixture, 46630, "robinhood-registry").tokens).toHaveLength(0);
  });
  it("NVDA is official with registry, uid and symbol checks passing", () => {
    const id = classify(NVDA, "NVDA", "NVIDIA • Robinhood Token", NVDA_UID);
    expect(id.status).toBe("official");
    expect(id.official?.kind).toBe("stock-token");
    expect(id.checks.find((c) => c.id === "onchain-uid")?.ok).toBe(true);
    expect(id.checks.find((c) => c.id === "onchain-symbol")?.ok).toBe(true);
  });
  it("an official address with a mismatching on-chain uid is flagged, not silently trusted", () => {
    const id = classify(NVDA, "NVDA", "x", "0x" + "1".repeat(64));
    expect(id.status).toBe("official");
    expect(id.checks.find((c) => c.id === "onchain-uid")?.ok).toBe(false);
  });
  it("uid that could not be read is reported as not evaluated", () => {
    expect(classify(NVDA, "NVDA", "x", null).checks.find((c) => c.id === "onchain-uid")?.ok).toBeNull();
  });
  it("core tokens from Robinhood docs are official", () => {
    const id = classify(USDG, "USDG", "Global Dollar");
    expect(id.status).toBe("official");
    expect(id.official?.source).toBe("robinhood-docs");
  });
  it("every registry token present in the mainnet scan classifies as official", () => {
    const official = new Set(stock.map((t) => t.address));
    const present = Object.keys(scanned).filter((a) => official.has(a as Hex));
    expect(present.length).toBeGreaterThan(30);
    for (const a of present) expect(classify(a, scanned[a].symbol, scanned[a].name).status).toBe("official");
  });
});

describe("real impersonation on mainnet (recorded scan)", () => {
  it.each([
    ["0x971ee6440297240871504a3b3a625c711e47b5fa", "USDG", "same-symbol"], // "United Syndicate of Degen Greed", 849 transfers
    ["0x7c611b62e39285b20760ac10da54186aa383ea9b", "USDG", "same-symbol"],
    ["0xd6b8cecde770507fc46cde7ea82dde383ed7a7e5", "USDG", "same-symbol"], // also copies the official name "Global Dollar"
    ["0xa61624b32742ae0561b47dc507450e35a34a9bf5", "NVDA", "same-symbol"], // "NVIDIA 3x Long"
    ["0xdecf74e4aa6ff30b1612e65665aaf650bedecba3", "NVDA", "same-symbol"],
  ])("%s imitating %s is high risk", (addr, sym, reason) => {
    const t = scanned[addr];
    const id = classify(addr, t.symbol, t.name);
    expect(id.status).toBe("impersonation-risk");
    expect(id.risk?.level).toBe("high");
    expect(id.risk?.matches[0].official.symbol).toBe(sym);
    expect(id.risk?.matches.map((m) => m.reason)).toContain(reason);
  });
  it("copying the official name is detected even with a different symbol", () => {
    const id = classify("0x" + "9".repeat(40), "GUSD2", "Global Dollar");
    expect(id.risk?.level).toBe("high");
    expect(id.risk?.matches[0].reason).toBe("same-name");
  });
  it("Robinhood-branded derivatives are medium, not high (LayerBank receipt token)", () => {
    const t = scanned["0xad9b5c0ea95cf998c1a31aaa8ac7a24de94bee69"]; // lRobUSDG, "LayerBank Robinhood USDG"
    const id = classify("0xad9b5c0ea95cf998c1a31aaa8ac7a24de94bee69", t.symbol, t.name);
    expect(id.status).toBe("impersonation-risk");
    expect(id.risk?.level).toBe("medium");
    expect(id.risk?.brandingClaim).toBe(true);
  });
  it("flags only a small share of the 892 scanned tokens", () => {
    const levels = { high: 0, medium: 0, notice: 0, unverified: 0, official: 0 };
    for (const [a, t] of Object.entries(scanned)) {
      const id = classify(a, t.symbol, t.name);
      if (id.status === "impersonation-risk") levels[id.risk!.level]++;
      else levels[id.status]++;
    }
    expect(levels.official).toBeGreaterThan(40);
    expect(levels.high).toBeLessThan(40);
    expect(levels.high + levels.medium + levels.notice).toBeLessThan(Object.keys(scanned).length * 0.1);
  });
});

describe("look-alike detection", () => {
  const other = "0x" + "a".repeat(40);
  it("case, zero-width and fullwidth variants match the official symbol", () => {
    for (const s of ["nvda", "NV​DA", "ＮＶＤＡ"]) expect(classify(other, s, null).risk?.level, s).toBe("high");
  });
  it("homoglyphs (Cyrillic/Greek) are detected as confusable", () => {
    const id = classify(other, "NVDА", null); // Cyrillic A
    expect(id.risk?.level).toBe("high");
    expect(id.risk?.matches[0].reason).toBe("confusable-symbol");
    expect(skeleton("ЅРУ")).toBe(skeleton("SPY"));
  });
  it("short official tickers are not matched as substrings (no false positives on common words)", () => {
    expect(stock.some((t) => t.symbol === "P")).toBe(true);
    expect(classify(other, "PEPE", "Pepe").status).toBe("unverified");
  });
  it("wrapper-style symbols that contain a long official symbol are a notice only", () => {
    const id = classify(other, "wNVDAx", "Wrapped thing");
    expect(id.risk?.level).toBe("notice");
  });
  it("unrelated tokens are unverified with no risk", () => {
    expect(classify(other, "PEPE2", "Some Meme")).toMatchObject({ status: "unverified", risk: null });
  });
  it("symbolKey is stable", () => {
    expect(symbolKey(" Nvda​ ")).toBe("nvda");
  });
});
