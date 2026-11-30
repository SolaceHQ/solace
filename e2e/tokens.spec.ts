import { test, expect, openTx, TX, TOKENS } from "./fixtures";

test.describe("verified token identity", () => {
  test("official stock token is marked official in transaction views", async ({ page }) => {
    await openTx(page, TX.stock);
    await page.getByRole("tab", { name: /Asset flow/ }).click();
    await expect(page.locator('[data-identity="official"]').first()).toBeVisible();
    await expect(page.getByText(/imitates official/)).toHaveCount(0);
  });

  test("a transaction moving an impostor USDG shows a token warning first", async ({ page }) => {
    await openTx(page, TX.impostorUsdg);
    await expect(page.getByText(/imitates official USDG: not an official Robinhood Chain token/).first()).toBeVisible();
    await expect(page.locator('[data-identity="risk-high"]').first()).toBeVisible();
  });

  test("official token page lists every passed check and its source", async ({ page }) => {
    await page.goto(`/address/${TOKENS.nvda}?network=mainnet`);
    await expect(page.getByText("Official Robinhood Chain token")).toBeVisible({ timeout: 30_000 });
    const checks = page.getByRole("list", { name: "Identity checks" }).locator("li");
    await expect(checks).toHaveCount(4);
    await expect(checks.getByLabel("Failed")).toHaveCount(0);
    await expect(page.getByText("On-chain uid() matches the registry id.")).toBeVisible();
    await expect(page.getByText(/Robinhood asset registry \(live\)/)).toBeVisible();
  });

  test("impostor token page warns and links to the official contract", async ({ page }) => {
    await page.goto(`/address/${TOKENS.impostorUsdg}?network=mainnet`);
    const alert = page.getByRole("alert").filter({ hasText: "imitates an official Robinhood Chain token" });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(alert.locator('a[href^="/address/0x5fc5360d0400a0fd4f2af552add042d716f1d168"]')).toBeVisible();
  });

  test("searching a ticker opens the official token; unknown tickers are not guessed", async ({ page }) => {
    await page.goto("/chain");
    await page.fill("#global-search", "nvda");
    await page.press("#global-search", "Enter");
    await expect(page).toHaveURL(new RegExp(`/address/${TOKENS.nvda}\\?network=mainnet`));
    await expect(page.getByText("Official Robinhood Chain token")).toBeVisible({ timeout: 30_000 });
    await page.fill("#global-search", "qqzzxxnotatoken");
    await page.press("#global-search", "Enter");
    await expect(page.getByRole("alert").filter({ hasText: "No official Robinhood Chain token matches" })).toBeVisible();
  });
});
