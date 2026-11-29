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

  test("evidence is stated, not blanket-verified: header, legend, labels, net scope and table note", async ({ page, request }) => {
    // What the data actually contains for this transaction decides what the page may claim.
    const api = await (await request.get(`/api/v1/tx/${TX.v4swap}?network=mainnet`)).json();
    const internal = (api.transfers as { internal: unknown; provenance: string }[]).filter((t) => t.internal);
    expect(internal.length).toBeGreaterThan(0);
    const anyIndexed = internal.some((t) => t.provenance === "indexed");
    const anyConfirmed = internal.some((t) => t.provenance === "verified");

    await openTx(page, TX.v4swap);
    await page.getByRole("tab", { name: /Asset flow/ }).click();
    const d = page.getByTestId("flow-diagram");
    const prov = d.getByTestId("flow-provenance");
    await expect(prov).toContainText("Verified");
    await expect(prov).toContainText("Derived"); // the network fee
    const legend = d.getByTestId("flow-legend");
    if (anyIndexed) {
      await expect(prov).toContainText("Indexed");
      await expect(legend).toContainText("Dotted: internal ETH indexed by Alchemy, not independently confirmed");
    } else {
      await expect(prov).not.toContainText("Indexed");
      await expect(legend).not.toContainText("Dotted");
    }
    if (anyConfirmed) await expect(legend).toContainText("or internal ETH confirmed by balances");
    await expect(d.getByText(/Event-log movements in execution order, then internal ETH/)).toBeVisible();
    // One arrow marker per asset id (no duplicate SVG ids).
    expect(await d.locator('marker[id="arrow-native"]').count()).toBe(1);
    // Each movement's accessible name says where its evidence comes from.
    await expect(d.locator('g[data-row-kind="fee"]')).toHaveAttribute("aria-label", /derived from the receipt$/);
    await expect(d.locator('g[data-row-kind="transfer"], g[data-row-kind="swap-in"], g[data-row-kind="swap-out"]').first()).toHaveAttribute("aria-label", /, (verified by event log \d+|internal ETH reported by Alchemy.*)$/);
    // The sender's net change says what it covers, and the fee is stated next to it.
    await d.getByRole("button", { name: /^Sender / }).click();
    const insp = page.getByTestId("flow-inspector");
    await expect(insp.getByTestId("lane-net-scope")).toContainText("excluding the network fee");
    await expect(insp.getByTestId("lane-fee")).toContainText("paid separately by the sender");
    // The table's net-change note matches the data actually included.
    await expect(page.getByTestId("net-changes-scope")).toContainText("including internal ETH reported by Alchemy");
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
