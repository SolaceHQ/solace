import { expect, test } from "@playwright/test";

const ADDRESS = "0xbc35e8784ebc805178d616244a95f0a349c3accf";

test("homepage shows the contract address and copies it exactly", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const box = page.getByTestId("contract-address");
  await expect(box).toBeInViewport();
  await expect(page.getByTestId("contract-address-value")).toHaveText(ADDRESS);
  await expect(box).not.toContainText(/verified|audited/i);
  await page.getByRole("button", { name: "Copy contract address" }).click();
  await expect(page.getByTestId("copy-contract-address")).toContainText("Copied!");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
  await expect(page.getByTestId("copy-contract-address")).toContainText("Copy", { timeout: 4000 });
  await expect(page.getByTestId("copy-contract-address")).not.toContainText("Copied!");
});

test("footer links to Solace on X and GitHub in a new tab", async ({ page }) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  const x = footer.getByRole("link", { name: "Solace on X" });
  const gh = footer.getByRole("link", { name: "Solace on GitHub" });
  await expect(x).toHaveAttribute("href", "https://x.com/solace_agent?s=11");
  await expect(gh).toHaveAttribute("href", "https://github.com/SolaceHQ/solace");
  for (const link of [x, gh]) {
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    await expect(link.locator("svg")).toBeVisible();
  }
});
