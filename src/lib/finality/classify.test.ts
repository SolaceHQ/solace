import { describe, expect, it } from "vitest";
import { classifyFinality } from "./classify";

const tags = { safe: 1_000, finalized: 900 };
const noBatch = { status: "no-batch" as const, batch: null, l1Confirmations: null };
const posted = (conf = "3") => ({ status: "ok" as const, batch: "418569", l1Confirmations: conf });

describe("finality classification (Robinhood's three stages)", () => {
  it("block at or below the finalized tag has Ethereum finality", () => {
    expect(classifyFinality(900, tags, posted()).stage).toBe("finalized");
    expect(classifyFinality(10, tags, posted()).stage).toBe("finalized");
  });
  it("block at or below the safe tag is posted, with L1 safe", () => {
    const f = classifyFinality(950, tags, posted());
    expect(f).toMatchObject({ stage: "posted", l1Safe: true });
  });
  it("block in a posted batch above the safe tag is posted, not yet L1 safe", () => {
    expect(classifyFinality(1_050, tags, posted("1"))).toMatchObject({ stage: "posted", l1Safe: false });
  });
  it("block with no batch yet is a soft confirmation only", () => {
    const f = classifyFinality(1_100, tags, noBatch);
    expect(f.stage).toBe("soft");
    expect(f.guarantee).toMatch(/Reversible only if the sequencer posts a batch with a different transaction order/);
  });
  it("never infers finality from confirmation counts", () => {
    // Thousands of L1 confirmations, but the finalized tag has not reached the block.
    expect(classifyFinality(1_050, tags, posted("100000")).stage).toBe("posted");
  });
  it("contradictory signals resolve to the lower stage and say so", () => {
    const f = classifyFinality(800, tags, noBatch);
    expect(f.stage).toBe("soft");
    expect(f.notes.join(" ")).toMatch(/disagree/);
  });
  it("missing signals give unknown, never a guarantee", () => {
    const f = classifyFinality(1_100, { safe: null, finalized: null }, { status: "error", batch: null, l1Confirmations: null });
    expect(f.stage).toBe("unknown");
    expect(f.guarantee).toMatch(/No guarantee/);
    expect(f.notes.length).toBe(2);
  });
  it("posted is still reported from NodeInterface when tags are unavailable", () => {
    expect(classifyFinality(1_100, { safe: null, finalized: null }, posted()).stage).toBe("posted");
  });
});
