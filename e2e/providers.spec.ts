import { test, expect, openTx, TX, EXECUTOR } from "./fixtures";

test.describe("optional indexed provider (Alchemy, replayed)", () => {
  test("transaction data-source panel attributes internal ETH to Alchemy", async ({ page }) => {
    await openTx(page, TX.v4swap);
    await expect(page.getByTestId("internal-source")).toContainText(/Alchemy/, { timeout: 30_000 });
  });

  test("related approval is checked against archive state", async ({ page }) => {
    await openTx(page, TX.v3swap);
    await page.getByRole("tab", { name: /Related/ }).click();
    await expect(page.getByTestId("archive-check").first()).toHaveText("Archive state consistent", { timeout: 60_000 });
  });

  test("wallet history lists indexed transfers with source attribution", async ({ page }) => {
    await page.goto(`/address/${EXECUTOR}?network=mainnet`);
    await page.getByRole("tab", { name: /Full history/ }).click();
    const h = page.getByTestId("wallet-history");
    await expect(h.locator("li[data-category]").first()).toBeVisible({ timeout: 30_000 });
    await expect(h.getByText(/Source: Alchemy Transfers API/)).toBeVisible();
    await h.getByRole("button", { name: "Incoming" }).click();
    await expect(h.locator("li[data-category]").first()).toBeVisible({ timeout: 30_000 });
  });

  for (const reason of ["budget-exhausted", "rate-limited", "malformed-response"] as const) {
    test(`wallet history falls back to the explorer when the provider reports ${reason}`, async ({ page }) => {
      await page.route("**/api/v1/address/*/history*", (r) =>
        r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ schema: "solace.history.v1", available: false, network: "mainnet", address: EXECUTOR, direction: "out", reason, detail: `Simulated ${reason}.` }) }),
      );
      await page.goto(`/address/${EXECUTOR}?network=mainnet`);
      await page.getByRole("tab", { name: /Full history/ }).click();
      await expect(page.getByTestId("history-fallback")).toContainText(`Simulated ${reason}.`, { timeout: 30_000 });
      await expect(page.getByText("Explorer history unavailable")).toBeVisible();
    });
  }
});
