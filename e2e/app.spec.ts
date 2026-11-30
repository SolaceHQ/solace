import { readFileSync } from "node:fs";
import { test, expect, openTx, TX, EXECUTOR } from "./fixtures";

test.describe.configure({ mode: "serial" });

test("search validates input, supports the / hotkey and opens an explicit-network permalink", async ({ page }) => {
  await page.goto("/chain");
  await page.fill("#global-search", "hello world");
  await page.press("#global-search", "Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Enter a transaction hash" })).toBeVisible();
  await page.fill("#global-search", "");
  await page.locator("main").click();
  await page.keyboard.press("/");
  await expect(page.locator("#global-search")).toBeFocused();
  await page.keyboard.type(TX.arbitrage);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/tx/${TX.arbitrage}\\?network=mainnet$`));
  await expect(page.getByText(/swapped/).first()).toBeVisible({ timeout: 30_000 });
});

test("transaction investigation: tabs, evidence jump, export, save, copy link", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTx(page, TX.arbitrage);
  for (const t of ["Asset flow", "Entities", "Events", "Call data", "Execution timeline"]) {
    await page.getByRole("tab", { name: new RegExp(t) }).click();
    await expect(page.getByRole("tab", { name: new RegExp(t) })).toHaveAttribute("aria-selected", "true");
  }
  await page.getByRole("button", { name: "log 8" }).first().click();
  await expect(page.getByRole("tab", { name: /Events/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#log-8")).toBeVisible();

  await page.getByRole("button", { name: /Export/ }).click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /Markdown/ }).click()]);
  const md = readFileSync((await dl.path())!, "utf8");
  expect(md).toContain("# Transaction investigation");
  expect(md).toContain(TX.arbitrage);

  await page.getByRole("button", { name: "Save investigation" }).click();
  await page.locator("dialog textarea").fill("Executor route, follow up.");
  await page.locator("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(page.locator("p", { hasText: "Executor route, follow up." })).toBeVisible();

  await page.getByRole("button", { name: "Copy link" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/tx/${TX.arbitrage}?network=mainnet`);

  await page.goto("/chain/saved");
  await expect(page.getByText("Executor route, follow up.")).toBeVisible();
  await page.fill('input[placeholder="Search titles, notes, hashes"]', "zzzz");
  await expect(page.getByText("No investigations match")).toBeVisible();
});

test("H1: native ETH swap is shown with medium confidence and the reason", async ({ page }) => {
  await openTx(page, TX.v4swap);
  const first = page.locator("li", { hasText: "Sender swapped" }).first();
  await expect(first.getByTitle("Medium confidence")).toBeVisible();
  // Alchemy is configured in e2e, so the cap is explained by the third-party index rather than RPC blindness.
  await expect(page.getByText(/come from Alchemy's internal-transfer index \(third party\), not from event logs, so confidence is capped at medium/).first()).toBeVisible();
});

test("H3: busy transaction is summarised and its timeline grouped", async ({ page }) => {
  await openTx(page, TX.busy);
  const summaries = page.locator("section", { has: page.getByRole("heading", { name: "What happened" }) }).locator("ul > li");
  expect(await summaries.count()).toBeLessThanOrEqual(10);
  await expect(page.getByText(/\(\d+ events\)/).first()).toBeVisible();
  const group = page.getByTestId("timeline").getByText(/^×\d+$/).first();
  await expect(group).toBeVisible();
  await page.getByRole("button", { name: /^Show all \d+$/ }).first().click();
  await expect(page.getByRole("button", { name: "Collapse" }).first()).toBeVisible();
});

test("stock token transfers show ERC-8056 share amounts", async ({ page }) => {
  await openTx(page, TX.stock);
  await page.getByRole("tab", { name: /Asset flow/ }).click();
  await expect(page.getByText(/shares \(scaled UI\)/).first()).toBeVisible();
  await expect(page.getByText("NVDA").first()).toBeVisible();
});

test("wallet investigation: coverage, aggregates, graph, honest explorer state, nonce label", async ({ page }) => {
  await page.goto(`/address/${EXECUTOR}?network=mainnet`);
  await expect(page.getByText("Scan coverage")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Nonce (contracts created)")).toBeVisible();
  await page.getByRole("tab", { name: /Counterparties/ }).click();
  await expect(page.locator('svg[role="img"]')).toBeVisible();
  await page.getByRole("tab", { name: /Full history/ }).click();
  await expect(page.getByTestId("wallet-history")).toBeVisible({ timeout: 30_000 });
});

test("network switch updates the URL and verifies the testnet chain id", async ({ page }) => {
  await page.goto("/chain");
  await page.getByTestId("chain-toolbar").locator("select").selectOption("testnet");
  await expect(page).toHaveURL(/network=testnet/);
  await expect(page.getByText("ID 46630 verified")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("chain-toolbar").locator("select").selectOption("mainnet");
  await expect(page.getByText("ID 4663 verified")).toBeVisible({ timeout: 30_000 });
});

test("H5: an entity permalink without a network resolves to mainnet even with a testnet preference", async ({ page }) => {
  await page.goto("/chain/settings");
  await page.getByRole("radio", { name: /Testnet/ }).check();
  await page.goto(`/tx/${TX.arbitrage}`);
  await expect(page.getByText(/swapped/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Transaction not found")).toHaveCount(0);
  await page.goto("/chain/settings");
  await page.getByRole("radio", { name: /Chain ID 4663$/ }).check();
});

test("blocks: latest, previous navigation", async ({ page }) => {
  await page.goto("/block/latest?network=mainnet");
  await expect(page.getByText("Block facts")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: /Previous/ }).click();
  await expect(page).toHaveURL(/\/block\/\d+\?network=mainnet/);
  await expect(page.getByText("Block facts")).toBeVisible({ timeout: 30_000 });
});

test("M4: security headers and CSP nonce on documents and API", async ({ page, request }) => {
  const res = await page.goto("/");
  const csp = res!.headers()["content-security-policy"];
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(csp).toContain("frame-ancestors 'none'");
  expect(res!.headers()["strict-transport-security"]).toContain("max-age=");
  const nonce = csp.match(/'nonce-([^']+)'/)![1];
  const scripts = await page.locator("script").evaluateAll((els) => els.map((e) => (e as HTMLScriptElement).nonce));
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.every((n) => n === nonce)).toBe(true);
  const api = await request.get("/api/v1/network?network=mainnet");
  expect(api.headers()["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
});

test("M6: entity pages render server metadata with a single title", async ({ request }) => {
  const html = await (await request.get(`/tx/${TX.arbitrage}`)).text();
  expect(html.match(/<title>/g)?.length).toBe(1);
  expect(html).toContain("<title>Tx 0x2ca9cf54…241158 · Solace</title>");
  expect(html).toMatch(/<meta name="description" content="Evidence-backed reconstruction of transaction 0x2ca9cf54/);
  const addr = await (await request.get(`/address/${EXECUTOR}`)).text();
  expect(addr).toContain("<title>Address 0xbce4…68bb · Solace</title>");
});

test("old explorer paths redirect to the on-chain tools, keeping the network", async ({ page }) => {
  for (const [from, to] of [["/transactions?network=testnet", "/chain/transactions?network=testnet"], ["/wallets", "/chain/wallets"], ["/blocks", "/chain/blocks"], ["/investigations", "/chain/saved"], ["/settings", "/chain/settings"], ["/integrations", "/chain/integrations"], ["/roadmap", "/chain/roadmap"]]) {
    await page.goto(from);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(to);
  }
});

test("all pages render without errors or horizontal overflow", async ({ page }) => {
  for (const p of ["/", "/pricing", "/app", "/app/connect", "/app/investigations/example", "/chain", "/chain/transactions", "/chain/wallets", "/chain/blocks", "/chain/saved", "/chain/integrations", "/chain/settings", "/docs", "/chain/roadmap"]) {
    await page.goto(p);
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), p).toBeLessThanOrEqual(0);
  }
});

test.afterAll(async ({ request }) => {
  const misses = await (await request.get(`http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}/__misses`)).json();
  expect(misses, "RPC cassette misses (re-record with npm run e2e:record)").toEqual([]);
});
