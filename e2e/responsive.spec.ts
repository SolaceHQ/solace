import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/**
 * Phone and tablet layouts (mobile QA round): the navigation menu, touch target sizes and long names,
 * at 320, 360, 390, 430, 768 and 1024 px. Runs in the desktop project with per-device viewports.
 */
const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_RPC_PORT) || 8545}`;
const NAME80 = "A80CharacterConnectionNameWithNoSpacesAtAllThatShouldNeverWrapOntoFiveLinesOK!!!";
const TITLE80 = "ConversationTitleWithNoSpacesThatIsExactlyEightyCharactersLongForLayoutTests1234";

const DEVICES = [
  { name: "small phone 320", width: 320, height: 640, touch: true },
  { name: "phone 360", width: 360, height: 740, touch: true },
  { name: "phone 390", width: 390, height: 844, touch: true },
  { name: "large phone 430", width: 430, height: 932, touch: true },
  { name: "iPad portrait 768", width: 768, height: 1024, touch: true },
  { name: "iPad landscape 1024", width: 1024, height: 768, touch: true },
];

/** Connect an agent through the real form against the mock (returns the agent page URL). */
async function connectAgent(page: Page, key: string, name: string) {
  await page.goto("/app/connect");
  const form = page.getByTestId("connect-form");
  await form.getByLabel("Connection name").fill(name);
  await form.getByLabel("OpenHands API key").fill(key);
  await form.getByLabel("Server").fill(MOCK);
  await form.getByRole("button", { name: "Connect and verify" }).click();
  await expect(page).toHaveURL(/\/app\/agents\/agt_/, { timeout: 30_000 });
  return page.url();
}

/**
 * The effective tap area of an element: hit-test points at its centre and 2 px inside a 44×44 box (or
 * its own box when larger) around the centre. A point counts when the element (or something inside it)
 * receives it, so padding and pseudo-element hit areas count and overlap with neighbours fails.
 */
async function tapProblems(page: Page, selector: string) {
  const els = await page.locator(selector).all();
  const problems: string[] = [];
  for (const el of els) {
    // Skip hidden-until-focused keyboard links (skip to content): not touch targets.
    if (!(await el.isVisible()) || (await el.evaluate((e) => e.matches(".sr-only")))) continue;
    await el.evaluate((e) => e.scrollIntoView({ block: "center", inline: "nearest" }));
    const bad = await el.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hw = Math.max(r.width, 44) / 2 - 2;
      const hh = Math.max(r.height, 44) / 2 - 2;
      const pts = [[cx, cy], [cx - hw, cy], [cx + hw, cy], [cx, cy - hh], [cx, cy + hh]];
      const missed = pts.filter(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return !hit || !(hit === e || e.contains(hit));
      });
      return missed.length ? `${e.tagName.toLowerCase()} "${(e.textContent ?? "").trim().slice(0, 30)}" ${Math.round(r.width)}×${Math.round(r.height)}` : null;
    });
    if (bad) problems.push(bad);
  }
  return problems;
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const d of DEVICES) {
  test.describe(`${d.name}`, () => {
    test.use({ viewport: { width: d.width, height: d.height }, hasTouch: d.touch, isMobile: d.width < 768 });

    if (d.width < 1024) {
      test("navigation menu opens fully, shows every link, closes and navigates", async ({ page }) => {
        for (const path of ["/", "/app", "/chain"]) {
          await page.goto(path);
          const burger = page.getByRole("button", { name: "Open menu" });
          await burger.click();
          const menu = page.getByRole("dialog", { name: "Menu" });
          await expect(menu).toBeVisible();
          await expect(burger).toHaveAttribute("aria-expanded", "true");
          // The panel covers the full viewport height (not trapped inside the 64 px header).
          const panel = await menu.locator("nav").locator("xpath=..").boundingBox(); // the sliding panel holding the links
          expect(panel!.height, `${path}: panel height`).toBeGreaterThanOrEqual(d.height - 1);
          // Every link can be seen and tapped: in the viewport (after scrolling the panel) and on top.
          const links = await menu.getByRole("link").all();
          expect(links.length, `${path}: links in menu`).toBeGreaterThan(3);
          for (const link of links) {
            await link.scrollIntoViewIfNeeded();
            const hit = await link.evaluate((e) => {
              const r = e.getBoundingClientRect();
              const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return { onTop: !!h && (h === e || e.contains(h)), inView: r.top >= 0 && r.bottom <= window.innerHeight, height: r.height };
            });
            expect(hit, `${path}: ${await link.textContent()}`).toMatchObject({ onTop: true, inView: true });
            expect(hit.height, `${path}: ${await link.textContent()} height`).toBeGreaterThanOrEqual(44);
          }
          // Focus moves into the dialog; the page behind does not scroll.
          await expect(menu.getByRole("button", { name: "Close menu" })).toBeFocused();
          expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
          // Escape closes and returns focus to the button.
          await page.keyboard.press("Escape");
          await expect(menu).toBeHidden();
          await expect(burger).toBeFocused();
          await expect(burger).toHaveAttribute("aria-expanded", "false");
          // A tap outside the panel closes it.
          await burger.click();
          await page.mouse.click(8, d.height / 2);
          await expect(menu).toBeHidden();
          // The close button closes it.
          await burger.click();
          await menu.getByRole("button", { name: "Close menu" }).click();
          await expect(menu).toBeHidden();
          expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");
        }
        // Navigating from the menu works and closes it.
        await page.goto("/app");
        await page.getByRole("button", { name: "Open menu" }).click();
        await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Signals" }).click();
        await expect(page).toHaveURL(/\/app\/signals$/);
        await expect(page.getByRole("dialog", { name: "Menu" })).toBeHidden();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
      });
    } else {
      test("desktop navigation is shown and the menu button is not", async ({ page }) => {
        await page.goto("/app");
        await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
      });
    }

    test("tap targets are at least 44×44 on the example investigation, overview and agent page", async ({ page }) => {
      await page.goto("/app/investigations/example");
      const example = await tapProblems(page, "main a[href], main button, main summary, header a[href], header button");
      expect(example, "example investigation").toEqual([]);
      await page.goto("/app");
      expect(await tapProblems(page, "main a[href], main button, header a[href], header button"), "overview").toEqual([]);
      await connectAgent(page, "e2e-good-key", "Tap targets");
      expect(await tapProblems(page, "main a[href], main button, header a[href], header button"), "agent page").toEqual([]);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });

    test("long names: one-line headings with the full name reachable", async ({ page }) => {
      const agentUrl = await connectAgent(page, "e2e-longtitle-key", NAME80);
      const checkHeading = async (full: string, label: string) => {
        const h1 = page.locator("main h1").first();
        const m = await h1.evaluate((el) => ({ lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) }));
        expect(m.lines, `${label}: heading lines`).toBe(1);
        expect(await h1.textContent(), `${label}: full name in the accessible text`).toContain(full);
        // The full name can be revealed on touch screens too, then collapsed again.
        const toggle = h1.getByRole("button");
        if (await toggle.count()) {
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-expanded", "true");
          const shown = h1.locator("[data-heading-text]");
          expect(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${label}: expanded shows the whole name`).toBe(true);
          expect(await overflow(page), `${label}: expanded overflow`).toBeLessThanOrEqual(0);
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-expanded", "false");
        } else {
          // Wide screens show the whole name on one line: nothing to reveal.
          const text = h1.locator("[data-heading-text]");
          expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${label}: fits without a toggle`).toBe(true);
        }
        expect(await overflow(page), `${label}: overflow`).toBeLessThanOrEqual(0);
      };
      await checkHeading(NAME80, "agent page");
      await page.getByTestId("conversations").getByRole("button", { name: "Investigate" }).click();
      await expect(page).toHaveURL(/\/app\/investigations\/inv_/, { timeout: 30_000 });
      await checkHeading(TITLE80, "investigation page");
      await page.goto(agentUrl);
    });
  });
}
