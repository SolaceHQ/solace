import { test, expect, openTx, TX, EXECUTOR } from "./fixtures";

test("mobile navigation: drawer, search overlay, bottom bar, touch targets", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("link", { name: "Integrations" }).click();
  await expect(page).toHaveURL(/\/integrations/);
  await page.getByRole("button", { name: "Search" }).click();
  await page.keyboard.type("124900000");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/block\/124900000\?network=mainnet/);
  await page.getByRole("navigation", { name: "Primary mobile" }).getByRole("link", { name: "Wallets" }).click();
  await expect(page).toHaveURL(/\/wallets/);
  const heights = await page.locator('nav[aria-label="Primary mobile"] a').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
});

test("mobile investigation pages have no horizontal overflow", async ({ page }) => {
  await openTx(page, TX.busy);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.goto(`/address/${EXECUTOR}?network=mainnet`);
  await expect(page.getByText("Scan coverage")).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("mobile asset flow is an ordered step list with an inspector", async ({ page }) => {
  await openTx(page, TX.arbitrage);
  await page.getByRole("tab", { name: /Asset flow/ }).click();
  const list = page.getByRole("list", { name: "Asset movements in execution order" });
  await expect(list).toBeVisible();
  await expect(list.locator("li")).toHaveCount(9); // 6 logged rows (incl. fee) + 3 internal ETH rows from the indexed provider
  await expect(list.locator('[data-row-kind="internal"], li:has-text("internal")').first()).toBeVisible();
  await list.locator('button[data-row-kind="mint"]').click();
  await expect(page.getByTestId("flow-inspector").getByText("Zero address (mint)")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
