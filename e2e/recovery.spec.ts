import type { Browser, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/**
 * Workspace recovery and browser transfer, end to end: a transfer link attaches a second browser (once),
 * a recovery code attaches a third, every attach is recorded, and revoking cuts a browser off at once.
 */
test.describe.configure({ mode: "serial" });

const MOCK_OPENHANDS = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;

async function investigated(page: Page) {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("OpenHands API key").fill("e2e-good-key");
  await form.getByLabel("Server").fill(MOCK_OPENHANDS);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/);
}

const freshPage = async (browser: Browser) => (await browser.newContext()).newPage();

test("a transfer link attaches another browser once; a recovery code attaches a third; revoking cuts them off", async ({ page, browser }) => {
  await investigated(page);

  // Browser A creates a transfer link.
  await page.goto("/app/settings");
  await expect(page.getByTestId("browser-row")).toHaveCount(1);
  await page.getByTestId("transfer-link-form").getByRole("button", { name: "Create a transfer link" }).click();
  const link = (await page.getByTestId("transfer-link").textContent())!;
  expect(link).toMatch(/\/app\/recover#t=[A-Za-z0-9_-]{43}$/);

  // Browser B opens it: nothing happens until it confirms, and the token leaves the address bar.
  const b = await freshPage(browser);
  await b.goto(link);
  await expect(b.getByTestId("attach-link-form")).toBeVisible();
  await expect.poll(() => b.url()).not.toContain("#t=");
  await b.getByRole("button", { name: "Attach this browser" }).click();
  await expect(b).toHaveURL(/\/app\?attached=1$/);
  await expect(b.getByText("This browser is now attached to the workspace.")).toBeVisible();
  await b.goto("/app/investigations");
  await expect(b.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);
  const bCookie = (await b.context().cookies()).find((c) => c.name === "solace_workspace")!;
  const aCookie = (await page.context().cookies()).find((c) => c.name === "solace_workspace")!;
  expect(bCookie.value).not.toBe(aCookie.value); // its own token, not a copy
  expect(bCookie.httpOnly).toBe(true);

  // The link works once.
  const c = await freshPage(browser);
  await c.goto(link);
  await c.getByRole("button", { name: "Attach this browser" }).click();
  await expect(c.getByTestId("attach-error")).toContainText("not valid");
  expect((await c.context().cookies()).filter((x) => x.name === "solace_workspace")).toEqual([]);

  // A sees both browsers, and the attach in Activity.
  await page.goto("/app/settings");
  await expect(page.getByTestId("browser-row")).toHaveCount(2);
  await page.goto("/app/activity");
  await expect(page.getByTestId("activity")).toContainText("A new browser was attached with a transfer link");

  // A recovery code (shown once) attaches browser C.
  await page.goto("/app/settings");
  await page.getByTestId("recovery-code-form").getByRole("button", { name: "Create a recovery code" }).click();
  const code = (await page.getByTestId("recovery-code").textContent())!;
  expect(code).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
  await page.reload();
  await expect(page.getByTestId("recovery-code")).toHaveCount(0);
  await expect(page.getByTestId("recovery-status")).toContainText("is active");
  await c.goto("/app/recover");
  await c.getByLabel("Recovery code").fill(code.toLowerCase());
  await c.getByRole("button", { name: "Attach this browser" }).click();
  await expect(c).toHaveURL(/\/app\?attached=1$/);
  await c.goto("/app/investigations");
  await expect(c.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);

  // A revokes all other browsers: B and C lose access at once; A keeps it.
  await page.goto("/app/settings");
  await expect(page.getByTestId("browser-row")).toHaveCount(3);
  await page.getByRole("button", { name: "Revoke all other browsers" }).click();
  await expect(page.getByText("Access was revoked.")).toBeVisible();
  await expect(page.getByTestId("browser-row")).toHaveCount(1);
  for (const other of [b, c]) {
    await other.goto("/app/investigations");
    await expect(other.getByText("No investigations yet")).toBeVisible();
  }
  await page.goto("/app/investigations");
  await expect(page.getByTestId("investigations-table").locator("tbody tr")).toHaveCount(1);
});

test("a browser with its own workspace is asked before it switches", async ({ page, browser }) => {
  await investigated(page);
  await page.goto("/app/settings");
  await page.getByTestId("transfer-link-form").getByRole("button", { name: "Create a transfer link" }).click();
  const link = (await page.getByTestId("transfer-link").textContent())!;

  const other = await freshPage(browser);
  await investigated(other); // has a workspace of its own
  await other.goto(link);
  await other.getByRole("button", { name: "Attach this browser" }).click();
  await expect(other.getByText("This browser already holds another workspace.")).toBeVisible();
  await other.getByRole("button", { name: "Replace and attach" }).click();
  await expect(other).toHaveURL(/\/app\?attached=1$/);
});

test("the recover page explains the holder model; an unknown code is refused", async ({ page }) => {
  await page.goto("/app/recover");
  await expect(page.getByText("Whoever holds a valid transfer link or recovery code gets the workspace")).toBeVisible();
  await page.getByLabel("Recovery code").fill("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG");
  await page.getByRole("button", { name: "Attach this browser" }).click();
  await expect(page.getByTestId("attach-error")).toContainText("not valid");
});
