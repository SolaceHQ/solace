import { test, expect, openTx, TX } from "./fixtures";

const fail = (route: import("@playwright/test").Route) =>
  route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "Simulated RPC outage." } }) });

test.describe("live chain-data states", () => {
  test.use({ expectedConsoleErrors: [/status of 503/] });

  test("no data: stats say Unavailable with the reason and a working Retry, never an endless skeleton", async ({ page }) => {
    let down = true;
    await page.route("**/api/v1/network?*", (r) => (down ? fail(r) : r.continue()));
    await page.goto("/chain?network=mainnet");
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
    await page.goto("/chain?network=mainnet");
    const status = page.getByTestId("network-live-status");
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    down = true;
    await expect(status).toHaveAttribute("data-state", "stale", { timeout: 15_000 });
    await expect(status).toContainText("Values below are not current");
    await expect(page.locator('[data-stale="true"]').first()).toBeVisible();
    // Last good data keeps its update time and the reason, and Retry recovers once the source is back.
    await expect(status).toContainText(/Updated \d+s ago/);
    await expect(status).toContainText("Refresh failed: Simulated RPC outage.");
    down = false;
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    await expect(status).not.toContainText("Values below are not current");
  });

  test("data served by a fallback RPC is disclosed as a fallback, with why the primary was not used", async ({ page }) => {
    const asFallback = async (route: import("@playwright/test").Route, patch: (j: Record<string, unknown>) => Record<string, unknown>) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: patch(await res.json()) });
    };
    await page.route("**/api/v1/network?*", (r) => asFallback(r, (j) => ({ ...j, rpcHost: "fallback.example", sourceRole: "fallback", fallbackReason: "TIMEOUT" })));
    await page.route("**/api/v1/block/**", (r) =>
      asFallback(r, (j) => ({ ...j, source: { ...(j.source as object), rpcHost: "fallback.example", role: "fallback", fallbackReason: "UPSTREAM_ERROR" } })),
    );
    await page.goto("/chain?network=mainnet");
    const status = page.getByTestId("network-live-status");
    await expect(status).toHaveAttribute("data-source", "fallback");
    await expect(status).toContainText("Fallback source: fallback.example. The primary RPC did not respond in time.");
    await expect(page.getByTestId("latest-live-status")).toHaveAttribute("data-source", "fallback");

    await page.goto("/block/latest?network=mainnet");
    const src = page.getByTestId("block-source");
    await expect(src).toHaveAttribute("data-source", "fallback");
    await expect(src).toContainText("fallback.example");
    await expect(src).toContainText("Fallback source. The primary RPC could not be reached or returned an error.");
  });

  test("primary-served data is labelled as the primary source", async ({ page }) => {
    await page.goto("/chain?network=mainnet");
    await expect(page.getByTestId("network-live-status")).toHaveAttribute("data-source", "primary");
    await page.goto("/block/latest?network=mainnet");
    await expect(page.getByTestId("block-source")).toHaveAttribute("data-source", "primary");
  });

  test("transaction feed discloses its source; a non-Robinhood RPC is labelled as operator-configured", async ({ page }) => {
    await page.goto("/chain/transactions?network=mainnet");
    const status = page.getByTestId("tx-feed-live-status");
    await expect(status).toHaveAttribute("data-state", /live|updating/, { timeout: 30_000 });
    // The e2e server points at a local mock RPC, so it must not be presented as the Robinhood endpoint.
    await expect(status).toContainText("Operator-configured RPC");
    await page.getByRole("button", { name: "Pause live updates" }).click();
    await expect(status).toHaveAttribute("data-state", "paused");
  });
});

test.describe("live-data failures are shown once per screen", () => {
  // One pattern: a two-element array here would be read by Playwright as [value, options].
  test.use({ expectedConsoleErrors: [/status of (429|503)/] });

  test("a rate-limited latest block is reported once, in one accessible status, with one Retry that recovers", async ({ page }) => {
    let limited = true;
    const message = "Robinhood Chain RPC rate limit reached. Retry shortly.";
    await page.route("**/api/v1/block/latest?*", (r) =>
      limited
        ? r.fulfill({ status: 429, contentType: "application/json", headers: { "retry-after": "3" }, body: JSON.stringify({ error: { code: "RATE_LIMITED", message } }) })
        : r.continue(),
    );
    await page.goto("/chain/transactions?network=mainnet");
    const status = page.getByTestId("tx-feed-live-status");
    await expect(status).toHaveAttribute("data-state", "unavailable");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toContainText(message);
    await expect(page.getByText(message)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
    limited = false;
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  const limiter = { code: "RATE_LIMITED", message: "Too many requests from this client. Try again in 3 seconds.", retryAfterSeconds: 3 };
  const rateLimit = (r: import("@playwright/test").Route) =>
    r.fulfill({ status: 429, contentType: "application/json", headers: { "retry-after": "3" }, body: JSON.stringify({ error: limiter }) });

  test("Overview: one rate limit hitting both live requests is reported once, with one Retry that recovers both", async ({ page }) => {
    let limited = true;
    await page.route("**/api/v1/network?*", (r) => (limited ? rateLimit(r) : r.continue()));
    await page.route("**/api/v1/block/latest?*", (r) => (limited ? rateLimit(r) : r.continue()));
    await page.goto("/chain?network=mainnet");
    const net = page.getByTestId("network-live-status");
    const latest = page.getByTestId("latest-live-status");
    await expect(net).toHaveAttribute("data-state", "unavailable");
    await expect(latest).toHaveAttribute("data-state", "unavailable");
    await expect(net).toHaveAttribute("role", "status");
    await expect(page.getByText(limiter.message)).toHaveCount(1);
    await expect(latest).toContainText("see the status above");
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
    // Placeholders add context only: no second message, no second Retry.
    await expect(page.getByText("Network activity unavailable")).toBeVisible();
    await expect(page.getByText("Latest transactions unavailable")).toBeVisible();
    limited = false;
    await net.getByRole("button", { name: "Retry" }).click();
    await expect(net).toHaveAttribute("data-state", /live|updating/);
    await expect(latest).toHaveAttribute("data-state", /live|updating/);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  test("Overview: a failure of only the latest block keeps its own single reason and Retry", async ({ page }) => {
    let down = true;
    await page.route("**/api/v1/block/latest?*", (r) =>
      down ? r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "Simulated RPC outage." } }) }) : r.continue(),
    );
    await page.goto("/chain?network=mainnet");
    const latest = page.getByTestId("latest-live-status");
    await expect(page.getByTestId("network-live-status")).toHaveAttribute("data-state", /live|updating/);
    await expect(latest).toHaveAttribute("data-state", "unavailable");
    await expect(page.getByText("Simulated RPC outage.")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
    down = false;
    await latest.getByRole("button", { name: "Retry" }).click();
    await expect(latest).toHaveAttribute("data-state", /live|updating/);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  test("Blocks: a rate limit is reported once, in one accessible status, with one Retry that recovers", async ({ page }) => {
    let limited = true;
    await page.route("**/api/v1/network?*", (r) => (limited ? rateLimit(r) : r.continue()));
    await page.goto("/chain/blocks?network=mainnet");
    const status = page.getByTestId("blocks-live-status");
    await expect(status).toHaveAttribute("data-state", "unavailable");
    await expect(status).toHaveAttribute("role", "status");
    await expect(page.getByText(limiter.message)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
    await expect(page.getByText("Blocks unavailable")).toBeVisible();
    limited = false;
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveAttribute("data-state", /live|updating/);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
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
