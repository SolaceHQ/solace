import { test, expect, openTx, TX, EXECUTOR } from "./fixtures";

test("mobile on-chain tools: menu, search overlay, touch targets", async ({ page }) => {
  await page.goto("/chain");
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(drawer).toBeVisible();
  const heights = await drawer.locator("nav a").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await drawer.getByRole("link", { name: "Data sources" }).click();
  await expect(page).toHaveURL(/\/chain\/integrations/);
  await expect(drawer).toBeHidden();
  await page.getByRole("button", { name: "Search" }).click();
  await page.keyboard.type("124900000");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/block\/124900000\?network=mainnet/);
  // No bottom bar any more: navigation lives in the top menu only.
  await expect(page.getByRole("navigation", { name: "Primary mobile" })).toHaveCount(0);
});

test("mobile landing: hamburger at the top right, primary actions, no overflow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Investigate what your agents do." })).toBeVisible();
  const burger = page.getByRole("button", { name: "Open menu" });
  const box = (await burger.boundingBox())!;
  expect(box.x + box.width).toBeGreaterThan(page.viewportSize()!.width - 40);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await burger.click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  for (const name of ["Execution tracing", "Agents", "Documentation", "Pricing", "Open workspace"]) await expect(menu.getByRole("link", { name })).toBeVisible();
  await menu.getByRole("link", { name: "Pricing" }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  for (const path of ["/", "/pricing", "/docs"]) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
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

test("New investigation opens search on mobile", async ({ page }) => {
  await page.goto("/chain?network=mainnet");
  await page.getByRole("button", { name: "New investigation" }).click();
  await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
});

for (const vp of [
  { name: "small phone", width: 360, height: 640 },
  { name: "short landscape", width: 740, height: 360 },
]) {
  test.describe(`on-chain tools layout (${vp.name})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    for (const path of ["/chain", "/chain/saved", "/chain/transactions", "/chain/wallets", `/tx/${TX.v3swap}`]) {
      test(`no horizontal overflow on ${path.slice(0, 12)}`, async ({ page }) => {
        await page.goto(`${path}?network=mainnet`);
        if (path.startsWith("/tx/")) await expect(page.getByTestId("timeline")).toBeVisible({ timeout: 30_000 });
        else await expect(page.locator("main h1")).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      });
    }
  });
}

test("mobile workspace: open without an account, connect form, menu with workspace navigation, no overflow", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("main").getByRole("link", { name: "Get started" }).first().click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("heading", { name: "Understand what your agents do." })).toBeVisible();
  await expect(page.getByTestId("get-started")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByTestId("get-started").getByRole("link", { name: "Connect agent" }).click();
  await expect(page.getByTestId("connect-form")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  for (const l of ["Overview", "Investigations", "Agents", "Activity", "Signals", "Connect agent", "Settings"]) await expect(menu.getByRole("link", { name: l })).toBeVisible();
  await menu.getByRole("link", { name: "Signals" }).click();
  await expect(page).toHaveURL(/\/app\/signals$/);
  for (const p of ["/app", "/app/investigations", "/app/investigations/example", "/app/agents", "/app/activity", "/app/signals", "/app/connect", "/app/settings"]) {
    await page.goto(p);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), p).toBeLessThanOrEqual(0);
  }
});
