import { test, expect, openTx, TX } from "./fixtures";

test.describe("visual asset flow", () => {
  test("two-hop swap: lanes, swap legs, inspector with evidence, asset filter, table fallback", async ({ page }) => {
    await openTx(page, TX.v3swap);
    await page.getByRole("tab", { name: /Asset flow/ }).click();
    const d = page.getByTestId("flow-diagram");
    await expect(d).toBeVisible();
    await expect(d.locator('g[data-row-kind="swap-in"]')).toHaveCount(2);
    await expect(d.locator('g[data-row-kind="swap-out"]')).toHaveCount(2);
    await expect(d.locator('g[data-row-kind="fee"]')).toHaveCount(1);

    // Inspect an edge, then jump to its evidence.
    await d.locator('g[data-row-kind="swap-in"]').first().click();
    const insp = page.getByTestId("flow-inspector");
    await expect(insp.getByText("Swap input")).toBeVisible();
    await expect(insp.getByText(/Swap event, log \d+/)).toBeVisible();
    await insp.getByRole("button", { name: /Transfer event, log \d+/ }).click();
    await expect(page.getByRole("tab", { name: /Events/ })).toHaveAttribute("aria-selected", "true");

    // Inspect a participant: derived net change.
    await page.getByRole("tab", { name: /Asset flow/ }).click();
    await d.getByRole("button", { name: /^Sender / }).click();
    await expect(page.getByTestId("flow-inspector").getByText("Net change")).toBeVisible();

    // Asset filter hides that asset's movements; fee toggle hides the fee.
    await d.getByRole("group", { name: "Assets shown" }).getByRole("button", { name: /^WETH/ }).click();
    await expect(d.locator('g[data-row-kind="swap-in"]')).toHaveCount(1);
    await d.getByRole("group", { name: "Assets shown" }).getByRole("button", { name: "Network fee" }).click();
    await expect(d.locator('g[data-row-kind="fee"]')).toHaveCount(0);

    // Accessible table fallback is retained.
    await expect(page.getByRole("heading", { name: "Table view" })).toBeVisible();
  });

  test("native ETH leg settled internally is drawn from the indexed provider, with attribution", async ({ page }) => {
    await openTx(page, TX.v4swap);
    await page.getByRole("tab", { name: /Asset flow/ }).click();
    const d = page.getByTestId("flow-diagram");
    await expect(d.getByText(/Alchemy \(third-party index\)/)).toBeVisible();
    const row = d.locator('g[data-row-kind="internal"], g[data-row-kind="swap-in"], g[data-row-kind="swap-out"]').filter({ hasText: /internal/ }).first();
    await row.click();
    await expect(page.getByTestId("internal-attribution")).toBeVisible();
  });
});
