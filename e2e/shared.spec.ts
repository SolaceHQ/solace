import { test, expect } from "./fixtures";
import { PLANTED_SECRET, SHARED_ID, SHARED_LONG_ID, SHARED_PRIVATE_ID } from "../src/lib/agents/sharedFixtures";

/**
 * "Investigate a shared OpenHands conversation": paste a Public Share link, get an investigation. The
 * OpenHands sharing endpoints are served by e2e/mock-rpc.ts from constructed fixtures (documented schema);
 * http://127.0.0.1 share links are accepted only because SOLACE_ALLOW_LOCAL_AGENT_URL=1 in tests.
 */
test.describe.configure({ mode: "serial" });

const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
const share = (id: string) => `${MOCK}/canvas/shared/conversations/${id}`;

async function submit(page: import("@playwright/test").Page, url: string) {
  await page.goto("/app/shared");
  const form = page.getByTestId("shared-form");
  await form.getByLabel("Shared conversation link").fill(url);
  await form.getByRole("button", { name: "Investigate" }).click();
}

test("a shared conversation link becomes a redacted investigation that names its source", async ({ page }) => {
  await page.goto("/app/investigations");
  await page.getByRole("link", { name: "Investigate a shared link" }).first().click();
  await expect(page).toHaveURL(/\/app\/shared$/);
  await expect(page.getByRole("heading", { level: 1, name: "Investigate a shared OpenHands conversation" })).toBeVisible();
  await expect(page.getByTestId("shared-disclosure")).toContainText("Only conversations their owner has shared publicly");

  await submit(page, share(SHARED_ID));
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/, { timeout: 30_000 });
  await expect(page.getByText(`Publicly shared OpenHands conversation · ${SHARED_ID}`)).toBeVisible();
  const note = page.getByTestId("shared-source");
  await expect(note).toContainText("read without the owner's API key");
  await expect(note).toContainText("16 events read");
  await expect(note).toContainText("Secrets were redacted in 1 text value");
  await expect(note.getByRole("link", { name: "Open the shared conversation" })).toHaveAttribute("href", `${MOCK}/canvas/shared/conversations/${SHARED_ID}`);
  await expect(page.getByTestId("shared-incomplete")).toHaveCount(0);

  // The existing pipeline's report: findings, timeline with results and errors, limitations.
  await expect(page.getByTestId("findings")).toContainText(/Permission denied|permission/i);
  const timeline = page.getByTestId("timeline");
  await timeline.locator("details").evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  await expect(timeline).toContainText("git push");
  await expect(timeline).toContainText("[REDACTED]");
  await expect(page.getByText("OpenHands does not publish the execution status of shared conversations", { exact: false })).toBeVisible();
  expect(await page.content()).not.toContain(PLANTED_SECRET);

  // Listed with its source.
  await page.goto("/app/investigations");
  await expect(page.getByTestId("investigations-table")).toContainText("Shared OpenHands conversation");
});

test("a conversation with more events than Solace reads is clearly marked incomplete", async ({ page }) => {
  await submit(page, share(SHARED_LONG_ID));
  await expect(page).toHaveURL(/\/app\/investigations\/inv_/, { timeout: 30_000 });
  await expect(page.getByTestId("shared-source")).toContainText("500 of 650 events read");
  await expect(page.getByTestId("shared-incomplete")).toBeVisible();
  await expect(page.getByText("Solace reads at most 500 events per shared conversation; 500 of 650 were read", { exact: false })).toBeVisible();
});

test("invalid, private and unshared links are refused with a reason and store nothing", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await submit(page, "https://example.com/canvas/shared/conversations/abc");
  await expect(page.getByTestId("shared-form")).toContainText("Only conversations shared from OpenHands Cloud");
  await submit(page, `${MOCK}/conversations/${SHARED_ID}`);
  await expect(page.getByTestId("shared-form")).toContainText("That is a private conversation link");
  await submit(page, share(SHARED_PRIVATE_ID));
  await expect(page.getByTestId("shared-error")).toContainText("not publicly shared");
  // No workspace was created for this browser.
  expect((await page.context().cookies()).some((c) => c.name === "solace_workspace")).toBe(false);
  await page.context().close();
});
