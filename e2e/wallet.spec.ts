import { test, expect, EXECUTOR } from "./fixtures";
import type { Page, Route } from "@playwright/test";

/** Distinct 32-byte hashes so each stream's rows can be told apart by their /tx/ link. */
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const record = (n: number, direction: "in" | "out") => ({
  uniqueId: `${H(n)}:log:0`,
  hash: H(n),
  blockNumber: 124_900_000 - n,
  timestamp: 1_764_000_000,
  category: "erc20",
  from: direction === "out" ? EXECUTOR : `0x${"ab".repeat(20)}`,
  to: direction === "out" ? `0x${"cd".repeat(20)}` : EXECUTOR,
  token: `0x${"ef".repeat(20)}`,
  amount: "1000",
  tokenId: null,
  traceAddress: null,
});
const page_ = (direction: "in" | "out", records: unknown[], nextCursor: string | null = null) =>
  JSON.stringify({ schema: "solace.history.v1", available: true, network: "mainnet", address: EXECUTOR, direction, source: "alchemy", records, nextCursor, tokens: {}, notes: [] });
const txLink = (scope: ReturnType<Page["getByTestId"]>, hash: string) => scope.locator(`a[href*="/tx/${hash}"]`);

async function openHistory(page: Page) {
  await page.goto(`/address/${EXECUTOR}?network=mainnet`);
  await page.getByRole("tab", { name: /Full history/ }).click();
  return page.getByTestId("wallet-history");
}

test.describe("wallet investigation", () => {
  // These tests inject failures on purpose (a 503 history page, a 422 scan, a 429); nothing else may log errors.
  test.use({ expectedConsoleErrors: [/status of (422|429|503)/] });

  test("a rate-limited wallet scan says how long to wait, keeps its controls, and recovers on Retry", async ({ page }) => {
    let limited = true;
    await page.route("**/api/v1/address/*?*", (r: Route) => {
      const u = new URL(r.request().url());
      if (u.pathname.split("/").length !== 5 || !limited) return r.continue();
      return r.fulfill({
        status: 429,
        contentType: "application/json",
        headers: { "retry-after": "4" },
        body: JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many requests from this client. Try again in 4 seconds.", retryAfterSeconds: 4 } }),
      });
    });
    await page.goto(`/address/${EXECUTOR}?network=mainnet`);
    await expect(page.getByText("Wallet scan failed")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Try again in 4 seconds.")).toBeVisible();
    await expect(page.getByTestId("scan-error-controls").getByLabel("Windows")).toBeVisible();
    limited = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Scan coverage")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("account-state-retrieved")).toContainText("State at the latest block when retrieved");
  });

  test("switching history direction mid-load never shows the other direction's rows", async ({ page }) => {
    await page.route("**/api/v1/address/*/history*", async (r: Route) => {
      const dir = new URL(r.request().url()).searchParams.get("direction");
      if (dir === "out") {
        await new Promise((res) => setTimeout(res, 1_500)); // the slow, superseded stream
        return r.fulfill({ status: 200, contentType: "application/json", body: page_("out", [record(1, "out")]) });
      }
      return r.fulfill({ status: 200, contentType: "application/json", body: page_("in", [record(2, "in")]) });
    });
    const h = await openHistory(page);
    await h.getByRole("button", { name: "Incoming" }).click();
    await expect(txLink(h, H(2))).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000); // the outgoing response has now arrived and must have been dropped
    await expect(txLink(h, H(2))).toBeVisible();
    await expect(txLink(h, H(1))).toHaveCount(0);
  });

  test("a failed 'Load older' retries that page and keeps the pages already loaded", async ({ page }) => {
    let olderAttempts = 0;
    await page.route("**/api/v1/address/*/history*", (r: Route) => {
      const cursor = new URL(r.request().url()).searchParams.get("cursor");
      if (!cursor) return r.fulfill({ status: 200, contentType: "application/json", body: page_("out", [record(10, "out")], "page2") });
      olderAttempts++;
      if (olderAttempts === 1) return r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "Simulated outage." } }) });
      return r.fulfill({ status: 200, contentType: "application/json", body: page_("out", [record(11, "out")]) });
    });
    const h = await openHistory(page);
    await expect(txLink(h, H(10))).toBeVisible({ timeout: 30_000 });
    await h.getByRole("button", { name: "Load older transfers" }).click();
    await expect(h.getByText("Could not load older transfers")).toBeVisible();
    await expect(txLink(h, H(10))).toBeVisible();
    await h.getByRole("button", { name: "Retry" }).click();
    await expect(txLink(h, H(11))).toBeVisible();
    await expect(txLink(h, H(10))).toBeVisible();
    expect(olderAttempts).toBe(2);
  });

  test("a failed 'Scan earlier' keeps the scan controls, offers Full history, and Newer recovers", async ({ page }) => {
    await page.route("**/api/v1/address/*?*", (r: Route) => {
      const u = new URL(r.request().url());
      if (u.pathname.split("/").length !== 5 || !u.searchParams.has("before")) return r.continue();
      return r.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "RANGE_TOO_LARGE", message: "This address has more token transfers in this range than the public RPC returns, even after splitting it. Try fewer windows, or use Full history." } }),
      });
    });
    await page.goto(`/address/${EXECUTOR}?network=mainnet`);
    await expect(page.getByText("Scan coverage")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /Scan earlier/ }).click();
    await expect(page.getByText("Wallet scan failed")).toBeVisible();
    const controls = page.getByTestId("scan-error-controls");
    await expect(controls.getByLabel("Windows")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Full history" })).toBeVisible();
    await controls.getByRole("button", { name: /Newer/ }).click();
    await expect(page.getByText("Scan coverage")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Wallet scan failed")).toHaveCount(0);
  });

  test("an empty scan says how short the range is and that it is not the whole history", async ({ page }) => {
    await page.route("**/api/v1/address/*?*", async (r: Route) => {
      const u = new URL(r.request().url());
      if (u.pathname.split("/").length !== 5) return r.continue();
      const res = await r.fetch();
      const j = await res.json();
      await r.fulfill({
        response: res,
        json: { ...j, transfers: [], counterparties: [], tokenFlows: [], totals: { transfers: 0, displayed: 0, counterparties: 0 }, scan: { ...j.scan, fromTimestamp: 1_764_000_000, toTimestamp: 1_764_007_560, complete: false } },
      });
    });
    await page.goto(`/address/${EXECUTOR}?network=mainnet`);
    const empty = page.getByTestId("transfers-empty");
    await expect(empty).toContainText("(about 2.1 hours)", { timeout: 30_000 });
    await expect(empty).toContainText("This is not the whole history");
    await expect(empty).toContainText("native ETH is not part of this scan");
    await expect(page.getByTestId("scan-span")).toContainText("about 2.1 hours");
  });

  test("a counterparty list limited to the most active says so, and the tab counts all of them", async ({ page }) => {
    await page.route("**/api/v1/address/*?*", async (r: Route) => {
      const u = new URL(r.request().url());
      if (u.pathname.split("/").length !== 5) return r.continue();
      const res = await r.fetch();
      const j = await res.json();
      await r.fulfill({ response: res, json: { ...j, totals: { ...j.totals, counterparties: j.counterparties.length + 250 } } });
    });
    await page.goto(`/address/${EXECUTOR}?network=mainnet`);
    const tab = page.getByRole("tab", { name: /Counterparties/ });
    await expect(tab).toBeVisible({ timeout: 30_000 });
    await tab.click();
    await expect(page.getByTestId("counterparties-limited")).toContainText(/most active of \d+ counterparties/);
    await expect(tab).toContainText(/2\d\d/);
  });
});
