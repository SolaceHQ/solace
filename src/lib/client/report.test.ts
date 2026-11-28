/** Export tests: reconstruction from a recorded mainnet transaction; finality and related data
 *  produced by the real classifier and rule functions. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, reconstruct } from "@/lib/reconstruct/transaction";
import { classifyFinality } from "@/lib/finality/classify";
import { poolStateRelationships } from "@/lib/related/rules";
import { txExportJson, txReportMarkdown, type TxExportExtras } from "./report";

const f = JSON.parse(readFileSync(join(__dirname, "..", "reconstruct", "__fixtures__", "v3swap.json"), "utf8"));
const r = reconstruct({
  network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx: f.tx, receipt: f.receipt, blockTimestamp: f.blockTimestamp, head: f.head,
  analysis: analyze(f.tx, f.receipt), kinds: f.kinds, tokens: f.tokens, poolTokens: f.poolTokens, v4Pools: f.v4Pools, v4LookupFailed: false, rpcHost: "test", fetchedAt: f.recordedAt,
});
const finality = { ...classifyFinality(r.block.number, { safe: r.block.number + 10, finalized: r.block.number + 5 }, { status: "ok" as const, batch: "418000", l1Confirmations: "120" }), checkedAt: "2026-11-28T12:00:00.000Z" };
const pool = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca";
const rels = poolStateRelationships(
  [{ tx: r.hash, at: { block: r.block.number, position: r.position, logIndex: 4 }, from: r.from, to: r.to, pool, kind: "swap", dir: "0to1", label: "pool | with pipe" }],
  [{ tx: `0x${"ab".repeat(32)}`, at: { block: r.block.number - 2, position: 0, logIndex: 1 }, from: `0x${"11".repeat(20)}`, to: null, pool, kind: "swap", dir: "1to0", label: "pool" }],
).map((x) => ({ ...x, timestamp: 1795850000 }));
const extras: TxExportExtras = {
  finality: { status: "included", data: finality },
  related: { status: "included", data: { at: { block: r.block.number, position: r.position }, relationships: rels, coverage: {}, limitations: ["No sender/nonce lookup."] } },
};

describe("transaction export", () => {
  it("markdown includes finality with its evidence and source model", () => {
    const md = txReportMarkdown(r, "note", extras);
    expect(md).toContain("## Finality");
    expect(md).toContain("**Stage:** Ethereum finality");
    expect(md).toContain("#418000, 120 L1 confirmations");
    expect(md).toContain("https://docs.robinhood.com/chain/transaction-finality/");
  });
  it("markdown includes related transactions with provenance, confidence, rationale and evidence", () => {
    const md = txReportMarkdown(r, undefined, extras);
    expect(md).toContain("## Related transactions");
    expect(md).toMatch(/\| before \| Pool state dependency \(earlier change\) \| derived \| high \| `0xabab/);
    expect(md).toContain("Rationale:");
    expect(md).toMatch(/Evidence: this tx log:4 .*related tx log:1/);
    expect(md).toContain("never from timing or shared addresses alone");
    expect(md).toContain("pool \\| with pipe"); // table-breaking characters escaped
  });
  it("unavailable sections are stated, not silently dropped", () => {
    const md = txReportMarkdown(r, undefined, { finality: { status: "unavailable", reason: "RPC rate limit reached." }, related: { status: "unavailable", reason: "Timed out." } });
    expect(md).toContain("## Finality\n\nUnavailable at export time: RPC rate limit reached.");
    expect(md).toContain("## Related transactions\n\nUnavailable at export time: Timed out.");
  });
  it("without extras the report is unchanged from before (backwards compatible)", () => {
    const md = txReportMarkdown(r);
    expect(md).not.toContain("## Finality");
    expect(md).not.toContain("## Related transactions");
  });
  it("JSON embeds the reconstruction unchanged alongside finality and related sections", () => {
    const j = txExportJson(r, extras, " note ", "2026-11-28T12:00:00.000Z");
    expect(j.schema).toBe("solace.tx-export.v1");
    expect(j.reconstruction).toBe(r);
    expect(j.reconstruction.schema).toBe("solace.tx.v1");
    expect(j.finality).toMatchObject({ status: "included", data: { stage: "finalized" } });
    expect(j.related).toMatchObject({ status: "included" });
    expect(j.note).toBe("note");
    expect(txExportJson(r, {}).finality).toEqual({ status: "unavailable", reason: "Not requested." });
  });
});
