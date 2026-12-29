import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
const BUDGET_MS = 100;
const HOLD_MS = 1500;
async function armProbe(page: Page, signal: string) {
  await page.evaluate((sel) => {
    const w = window as unknown as { __ack: number | null };
    if (document.querySelector(sel)) throw new Error(`probe armed while its signal is already on the page: ${sel}`);
    w.__ack = null;
    let t0: number | null = null;
    const down = (e: Event) => { if (t0 === null) t0 = e.timeStamp; };
    for (const t of ["pointerup", "click", "keydown", "submit"]) document.addEventListener(t, down, { capture: true, once: false });
    const mo = new MutationObserver(() => {
      if (w.__ack === null && t0 !== null && document.querySelector(sel)) {
        requestAnimationFrame(() => requestAnimationFrame(() => { if (w.__ack === null) w.__ack = performance.now() - t0!; }));
      }
    });
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }, signal);
}
async function holdDestination(page: Page) {
  await page.route(/\/financials\/analytics(\/|\?|$)/, async (route) => {
    const req = route.request();
    if (req.url() === page.url()) return route.continue();
    await new Promise((r) => setTimeout(r, HOLD_MS));
    return route.continue();
  });
}
test.describe("HON-109 Analytics controls acknowledge a press", () => {
  test("the section tab and the period Show button are acknowledged within the budget on a warm run", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/financials/analytics");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await holdDestination(page);
    const TAB = 'main a[href*="/financials/analytics/clients"]';
    await armProbe(page, `${TAB} [role="status"]:not(:empty)`);
    await page.locator(TAB).first().click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ack: number | null }).__ack), { timeout: 5000 }).not.toBeNull();
    const tab = await page.evaluate(() => (window as unknown as { __ack: number }).__ack);
    console.log("HON109", test.info().project.name, "analytics.tab", tab.toFixed(1));
    expect(tab, "tab acknowledgement (ms)").toBeLessThan(BUDGET_MS);
    await expect(page.locator(`${TAB} [data-link-pending="true"]`).first()).toBeVisible();
    await expect(page).toHaveURL(/\/financials\/analytics\/clients/, { timeout: 15_000 });
    await page.goto("/financials/analytics");
    await armProbe(page, 'button[type="submit"][aria-busy="true"]');
    await page.locator('select[name="period"]').selectOption("previous_month");
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ack: number | null }).__ack), { timeout: 5000 }).not.toBeNull();
    const show = await page.evaluate(() => (window as unknown as { __ack: number }).__ack);
    console.log("HON109", test.info().project.name, "analytics.show", show.toFixed(1));
    expect(show, "period Show acknowledgement (ms)").toBeLessThan(BUDGET_MS);
    const busy = page.locator('button[type="submit"][aria-busy="true"]');
    await expect(busy.locator('[data-pending-mark="true"]')).toBeVisible();
    await expect(busy).toBeDisabled();
  });
});
