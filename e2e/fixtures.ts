import { test as base, expect, type Page } from "@playwright/test";

export const TX = {
  arbitrage: "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158",
  v4swap: "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69",
  stock: "0x4a33542b9e45ca363af50f3daf3f03c14f80a5f249a6e00ec407800077a2ca00",
  busy: "0x1fe9abbd12347a8e93115c3d8c356bbb424ad254186f783191d6ff19c6260d26",
  impostorUsdg: "0xed69049a5c432449b0ce5318c002256204bc029812af795a9aca3fd534a3ccc2",
  v3swap: "0x6780a6f519cba9f789b3d444c6feeb0780bfdd9edc1a44a2eddf3b7b783a3266",
  approval: "0xbf41ed0ff12ecb9e5dca882f337cf1e113ba7e6ebf72bdc72a8fab712f278b48",
};
export const TOKENS = {
  nvda: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec",
  impostorUsdg: "0x971ee6440297240871504a3b3a625c711e47b5fa",
};
export const EXECUTOR = "0xbce4db078e159fb0a75bd5c69421e17486aa68bb";

/** Every test fails on uncaught page errors or console errors (including CSP violations). */
export const test = base.extend<{ consoleErrors: string[]; expectedConsoleErrors: RegExp[] }>({
  /** Per-test opt-in for console errors a test provokes on purpose (e.g. a simulated 503). */
  expectedConsoleErrors: [[], { option: true }],
  consoleErrors: [
    async ({ page, expectedConsoleErrors }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => {
        const t = m.text();
        if (m.type() === "error" && !/status of 404/.test(t) && !expectedConsoleErrors.some((re) => re.test(t))) errors.push(t);
      });
      await use(errors);
      expect(errors, "console errors").toEqual([]);
    },
    { auto: true },
  ],
});

export async function openTx(page: Page, hash: string) {
  await page.goto(`/tx/${hash}?network=mainnet`);
  await expect(page.getByRole("heading", { name: "What happened" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("timeline")).toBeVisible({ timeout: 30_000 });
}

export { expect };
