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

// Bottom navigation must never cover page content: at the end of every core page the last
// interactive element sits fully above the fixed bar, on a small phone and a short landscape viewport.
for (const vp of [
  { name: "small phone", width: 360, height: 640 },
  { name: "short landscape", width: 740, height: 360 },
]) {
  test.describe(`bottom navigation clearance (${vp.name})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    for (const path of ["/", "/investigations", "/transactions", "/wallets", `/tx/${TX.v3swap}`]) {
      test(`content clears the bottom bar on ${path.slice(0, 12)}`, async ({ page }) => {
        await page.goto(`${path}?network=mainnet`);
        if (path.startsWith("/tx/")) await expect(page.getByTestId("timeline")).toBeVisible({ timeout: 30_000 });
        else await expect(page.locator("main h1")).toBeVisible();
        const r = await page.evaluate(async () => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          await new Promise((res) => setTimeout(res, 300));
          const nav = document.querySelector('nav[aria-label="Primary mobile"]')!.getBoundingClientRect();
          const els = [...document.querySelectorAll("#main button, #main a, #main [role=tab], #main input")].filter((e) => (e as HTMLElement).offsetParent);
          const bottom = Math.max(...els.map((e) => e.getBoundingClientRect().bottom));
          return { navTop: nav.top, navHeight: nav.height, bottom };
        });
        expect(r.navHeight).toBeGreaterThanOrEqual(44);
        expect(r.bottom).toBeLessThanOrEqual(r.navTop);
      });
    }
    test("New investigation opens search on mobile", async ({ page }) => {
      await page.goto("/?network=mainnet");
      await page.getByRole("button", { name: "New investigation" }).click();
      await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
    });
  });
}
