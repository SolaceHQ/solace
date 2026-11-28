import { readFileSync } from "node:fs";
import { test, expect, openTx, TX } from "./fixtures";

const exportFile = async (page: import("@playwright/test").Page, item: RegExp) => {
  await page.getByRole("button", { name: /Export/ }).click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: item }).click()]);
  return readFileSync((await dl.path())!, "utf8");
};

test.describe("investigation exports", () => {
  test("markdown includes finality and related transactions with evidence", async ({ page }) => {
    await openTx(page, TX.v3swap);
    const md = await exportFile(page, /Markdown/);
    expect(md).toContain("## Finality");
    expect(md).toContain("**Stage:** Ethereum finality");
    expect(md).toContain("## Related transactions");
    expect(md).toContain("Approval that enabled a spend here");
    expect(md).toMatch(/Evidence: .*this tx log:\d+/);
    await expect(page.getByTestId("export-status")).toContainText("Exported with finality and related transactions");
  });

  test("JSON embeds the reconstruction with finality and related sections", async ({ page }) => {
    await openTx(page, TX.v3swap);
    const j = JSON.parse(await exportFile(page, /JSON/));
    expect(j.schema).toBe("solace.tx-export.v1");
    expect(j.reconstruction.schema).toBe("solace.tx.v1");
    expect(j.reconstruction.hash).toBe(TX.v3swap);
    expect(j.finality.status).toBe("included");
    expect(j.finality.data.stage).toBe("finalized");
    expect(j.related.status).toBe("included");
    expect(j.related.data.relationships.some((x: { type: string }) => x.type === "approval-enabled")).toBe(true);
  });

  test.describe("when a section fails", () => {
  test.use({ expectedConsoleErrors: [/status of 503/] });
  test("a failed section is marked unavailable in the file and in the status message", async ({ page }) => {
    await page.route("**/api/v1/tx/*/related**", (route) => route.fulfill({ status: 503, json: { error: { code: "UPSTREAM_BUSY", message: "Solace is at its upstream chain query capacity." } } }));
    await openTx(page, TX.v3swap);
    const md = await exportFile(page, /Markdown/);
    expect(md).toContain("## Related transactions\n\nUnavailable at export time: Solace is at its upstream chain query capacity.");
    expect(md).toContain("## Finality");
    await expect(page.getByTestId("export-status")).toContainText("Unavailable sections are marked in the file: related transactions");
  });
});
});
