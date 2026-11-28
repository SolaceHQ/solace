import { test, expect, openTx, TX } from "./fixtures";
import { classifyFinality } from "../src/lib/finality/classify";

test.describe("L2 transaction finality", () => {
  test("recorded transaction shows Ethereum finality with evidence and stops polling", async ({ page }) => {
    await openTx(page, TX.arbitrage);
    const panel = page.getByTestId("finality");
    await expect(panel).toHaveAttribute("data-stage", "finalized", { timeout: 30_000 });
    await expect(panel.locator('[aria-current="step"]')).toContainText("Ethereum finality");
    await expect(panel.getByText(/Full finality/)).toBeVisible();
    await expect(panel.getByText("L1 batch")).toBeVisible();
    await expect(page.getByText("Confirmations at fetch")).toHaveCount(0); // replaced (audit M10)
  });

  // Rendering of earlier stages. Responses are produced by the real classifier from
  // signal shapes observed on mainnet (a revert for "no batch yet", a posted batch above the safe tag).
  for (const [name, f] of [
    ["soft", classifyFinality(125_014_500, { safe: 125_006_000, finalized: 125_002_000 }, { status: "no-batch", batch: null, l1Confirmations: null })],
    ["posted", classifyFinality(125_007_000, { safe: 125_006_000, finalized: 125_002_000 }, { status: "ok", batch: "418587", l1Confirmations: "2" })],
  ] as const) {
    test(`${name} stage renders the documented guarantee and keeps refreshing`, async ({ page }) => {
      let calls = 0;
      await page.route("**/api/v1/finality/**", (route) => {
        calls++;
        return route.fulfill({ json: { ...f, network: "mainnet", checkedAt: new Date().toISOString(), rpcHost: "test" } });
      });
      await openTx(page, TX.arbitrage);
      const panel = page.getByTestId("finality");
      await expect(panel).toHaveAttribute("data-stage", name);
      await expect(panel.locator('[aria-current="step"]')).toContainText(name === "soft" ? "Soft confirmation" : "Posted to Ethereum");
      await expect(panel.getByText(name === "soft" ? /Reversible only if the sequencer/ : /Ordering is fixed/)).toBeVisible();
      await expect(panel.getByText(/Typically: about 13 minutes after posting/)).toBeVisible();
      await expect(page.getByText(/refreshing every 15s/)).toBeVisible();
      expect(calls).toBeGreaterThan(0);
    });
  }

  test("block page shows block finality and relabels block counts", async ({ page }) => {
    await page.goto("/block/124906898?network=mainnet");
    await expect(page.getByTestId("finality")).toHaveAttribute("data-stage", "finalized", { timeout: 30_000 });
    await expect(page.getByText("L2 blocks, not a finality measure")).toBeVisible();
  });
});
