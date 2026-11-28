import { test, expect, openTx, TX } from "./fixtures";

const fail = (route: import("@playwright/test").Route) =>
  route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "Simulated RPC outage." } }) });

test.describe("live chain-data states", () => {
  test.use({ expectedConsoleErrors: [/status of 503/] });

  test("no data: stats say Unavailable with the reason and a working Retry, never an endless skeleton", async ({ page }) => {
    let down = true;
    await page.route("**/api/v1/network?*", (r) => (down ? fail(r) : r.continue()));
    await page.goto("/?network=mainnet");
    const status = page.getByTestId("network-live-status");
    await expect(status).toHaveAttribute("data-state", "unavailable");
    await expect(status).toContainText("Simulated RPC outage.");
    await expect(page.getByText("Unavailable", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Network activity unavailable")).toBeVisible();
    down = false;
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    await expect(status).toContainText(/Updated \d+s ago/);
  });

  test("failed refresh after success: values are marked stale, not presented as current", async ({ page }) => {
    let down = false;
    await page.route("**/api/v1/network?*", (r) => (down ? fail(r) : r.continue()));
    await page.goto("/?network=mainnet");
    const status = page.getByTestId("network-live-status");
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    down = true;
    await expect(status).toHaveAttribute("data-state", "stale", { timeout: 15_000 });
    await expect(status).toContainText("Values below are not current");
    await expect(page.locator('[data-stale="true"]').first()).toBeVisible();
  });

  test("transaction feed discloses its source; a non-Robinhood RPC is labelled as operator-configured", async ({ page }) => {
    await page.goto("/transactions?network=mainnet");
    const status = page.getByTestId("tx-feed-live-status");
    await expect(status).toHaveAttribute("data-state", /live|updating/, { timeout: 30_000 });
    // The e2e server points at a local mock RPC, so it must not be presented as the Robinhood endpoint.
    await expect(status).toContainText("Operator-configured RPC");
    await page.getByRole("button", { name: "Pause live updates" }).click();
    await expect(status).toHaveAttribute("data-state", "paused");
  });
});

test.describe("investigation trust signals", () => {
  test("transaction page shows network, block, finality, source and retrieval time with an evidence legend", async ({ page }) => {
    await openTx(page, TX.v3swap);
    const bar = page.getByTestId("tx-provenance");
    await expect(bar).toContainText("chain ID 4663");
    await expect(bar).toContainText(/#\d{1,3}(,\d{3})+/);
    await expect(page.getByTestId("tx-provenance-finality")).not.toContainText("Checking", { timeout: 30_000 });
    await expect(page.getByTestId("tx-provenance-source")).toContainText("Operator-configured RPC");
    await expect(bar).toContainText("Retrieved");
    await expect(page.getByTestId("evidence-legend")).toContainText("raw on-chain data");
  });
});
