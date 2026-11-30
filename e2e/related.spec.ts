import { test, expect, openTx, TX } from "./fixtures";

test.describe("related transactions and dependencies", () => {
  test("swap shows the enabling approval and pool state dependency, with evidence", async ({ page }) => {
    await openTx(page, TX.v3swap);
    await page.getByRole("tab", { name: "Related" }).click();
    const panel = page.getByTestId("related");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const before = panel.getByRole("region", { name: "Before this transaction" });
    const approval = before.locator('[data-rel-type="approval-enabled"]').first();
    await expect(approval).toBeVisible();
    await expect(approval.getByText("Inferred")).toBeVisible();
    await expect(before.locator('[data-rel-type="pool-state-before"]').first().getByText("Derived")).toBeVisible();
    await approval.getByRole("button", { name: "Evidence" }).click();
    await expect(approval.getByText(/an account without code/)).toBeVisible();
    // Evidence in this transaction jumps to the event.
    await approval.getByRole("button", { name: /^log \d+$/ }).click();
    await expect(page.getByRole("tab", { name: /Events/ })).toHaveAttribute("aria-selected", "true");
  });

  test("filters by relationship category and states coverage", async ({ page }) => {
    await openTx(page, TX.v3swap);
    await page.getByRole("tab", { name: "Related" }).click();
    const panel = page.getByTestId("related");
    await panel.getByRole("button", { name: /^Approvals/ }).click();
    await expect(panel.locator('[data-rel-type^="pool-state"]')).toHaveCount(0);
    await expect(panel.locator('[data-rel-type="approval-enabled"]')).toHaveCount(1);
    await panel.getByText("Coverage and limitations").click();
    await expect(panel.getByText(/Timing or a shared address alone never creates a link here/)).toBeVisible();
  });

  test("a transaction named only in the evidence (a sandwich back-run) can be opened", async ({ page }) => {
    const back = `0x${"be".repeat(32)}`;
    await page.route("**/api/v1/tx/*/related?*", async (route) => {
      const res = await route.fetch();
      const j = await res.json();
      const front = `0x${"fa".repeat(32)}`;
      j.relationships.push({
        id: "sandwich:test", type: "possible-sandwich", direction: "before", tx: front, at: { block: j.at.block - 1, position: 0, logIndex: 0 }, timestamp: null,
        summary: "Possible sandwich (test)", provenance: "inferred", confidence: "medium", rationale: "Test rationale.",
        evidence: [{ side: "related", ref: "log:0", note: "Front swap" }, { side: "related", ref: `tx:${back}`, note: "Back swap" }],
      });
      await route.fulfill({ response: res, json: j });
    });
    await openTx(page, TX.v3swap);
    await page.getByRole("tab", { name: "Related" }).click();
    const card = page.getByTestId("related").locator('[data-rel-type="possible-sandwich"]');
    await card.getByRole("button", { name: "Evidence" }).click();
    await expect(card.getByTestId("evidence-tx-link").getByRole("link")).toHaveAttribute("href", new RegExp(`/tx/${back}`));
  });

  test("an approval links forward to the transaction that used it", async ({ page }) => {
    await openTx(page, TX.approval);
    await page.getByRole("tab", { name: "Related" }).click();
    const after = page.getByTestId("related").getByRole("region", { name: "After this transaction" });
    await expect(after.locator('[data-rel-type="approval-used"]')).toBeVisible({ timeout: 30_000 });
  });
});
