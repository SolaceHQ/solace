import { test, expect, openTx, TX, EXECUTOR } from "./fixtures";

test("mobile on-chain tools: menu, search overlay, touch targets", async ({ page }) => {
  await page.goto("/chain");
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(drawer).toBeVisible();
  // Measure the settled layout: while the panel's fade-in (a 2 px translate) runs, bounding boxes
  // can read a fraction of a pixel short (43.99997). The 44 px requirement itself is unchanged.
  await drawer.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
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
  for (const p of ["/app", "/app/investigations", "/app/investigations/example", "/app/agents", "/app/activity", "/app/signals", "/app/connect", "/app/settings", "/app/recover"]) {
    await page.goto(p);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), p).toBeLessThanOrEqual(0);
  }
});

test("QA: long unbroken connection names never cause horizontal overflow", async ({ page }) => {
  const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
  const long = "AVeryLongConnectionNameWithoutAnySpacesThatKeepsGoingAndGoingUntilEightyChars"; // 78 chars
  // Visible overflow: the window scrolling sideways, or any element showing past the right edge of the
  // main column. Content clipped by an ancestor (truncated text, scroll containers) is not visible, so its
  // right edge is capped at the clipping ancestor's.
  const overflow = () =>
    page.evaluate(() => {
      const main = document.querySelector("main")!;
      const edge = main.getBoundingClientRect().right;
      let worst: Element | null = null;
      let spill = 0;
      for (const el of main.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        let right = r.right;
        for (let a = el.parentElement; a && a !== main; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o !== "visible") right = Math.min(right, a.getBoundingClientRect().right);
        }
        if (right - edge > spill) [spill, worst] = [right - edge, el];
      }
      const v = Math.max(document.documentElement.scrollWidth - window.innerWidth, spill > 1 ? spill : 0);
      return v > 0 ? `${Math.round(v)}px <${worst?.tagName.toLowerCase()} class="${worst?.getAttribute("class")}"> ${worst?.textContent?.slice(0, 50)}` : 0;
    });
  const everyWidth = async (label: string) => {
    for (const width of [360, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overflow(), `${label} at ${width}px`).toBe(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("Connection name").fill(long);
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK);
  await everyWidth("connect form");
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await everyWidth("agent page");
  await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/, { timeout: 30_000 });
  await everyWidth("investigation page");
  for (const p of ["/app", "/app/agents", "/app/investigations", "/app/activity", "/app/signals", "/app/settings", "/app/recover"]) {
    await page.goto(p);
    await everyWidth(p);
  }
});

test("bug 2: an 80-character name is one truncated line in the agent heading and in activity, on every width", async ({ page }) => {
  const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
  const name = "A80CharacterConnectionNameWithNoSpacesAtAllThatShouldNeverWrapOntoThreeLinesOK!!"; // 80 chars
  expect(name).toHaveLength(80);
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("Connection name").fill(name);
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  const lines = (sel: string) =>
    page.locator(sel).first().evaluate((el) => {
      const lh = parseFloat(getComputedStyle(el).lineHeight);
      const text = el.querySelector("[data-heading-text]") ?? el; // truncation happens on the heading's text
      return { lines: Math.round(el.getBoundingClientRect().height / lh), clipped: text.scrollWidth > text.clientWidth, title: el.getAttribute("title") };
    });
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const h = await lines("main h1");
    expect(h.lines, `heading lines at ${width}px`).toBe(1);
    expect(h.title, "full name kept as a tooltip").toBe(name);
    if (width < 1440) expect(h.clipped, `heading truncated at ${width}px`).toBe(true);
  }
  // The remove-confirmation dialog fits a small phone.
  await page.setViewportSize({ width: 360, height: 700 });
  await page.getByRole("button", { name: "Remove connection" }).click();
  const box = (await page.getByRole("dialog").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  for (const b of await page.getByRole("dialog").getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  await page.goto("/app/activity");
  const entry = page.getByTestId("activity").locator("li").filter({ hasText: "Connected" }).first().locator("p").first();
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const e = await entry.evaluate((el) => ({ lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), text: el.textContent ?? "", title: el.querySelector("[title]")?.getAttribute("title") ?? el.getAttribute("title") }));
    expect(e.lines, `activity entry lines at ${width}px`).toBe(1);
    expect(e.text).not.toContain(name); // the name is shortened...
    expect(e.text).toContain("…");
    expect(e.title, "...and the full entry is kept as a tooltip").toContain(name);
  }
});

test("mobile landing: the full contract address fits and copies", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const value = page.getByTestId("contract-address-value");
  await expect(value).toHaveText("0xbc35e8784ebc805178d616244a95f0a349c3accf");
  const box = await value.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= (page.viewportSize()?.width ?? 0)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Copy contract address" }).tap();
  await expect(page.getByTestId("copy-contract-address")).toContainText("Copied!");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("0xbc35e8784ebc805178d616244a95f0a349c3accf");
});
