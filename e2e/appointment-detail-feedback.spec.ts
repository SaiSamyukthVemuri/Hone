import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getOwnerPractitionerId, getStudioTimezone, seedE2eClient, seedE2eStudio, seedFutureAppointmentAt, sql } from "./helpers/seed";
const T = 20_000;
// Two frames let the input's :hover/:active start its transition; then every finite transition on the element or an ancestor (colour is inherited) is waited out.
const settled = (l: Locator) =>
  l.evaluate(async (el) => {
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
    void getComputedStyle(el).backgroundColor;
    await frame();
    await frame();
    for (let round = 0; round < 20; round++) {
      const moving = document.getAnimations().filter((a) => {
        const effect = a.effect as KeyframeEffect | null;
        if (!effect?.target?.contains(el) || a.playState !== "running") return false;
        return effect.getComputedTiming().endTime !== Infinity;
      });
      if (moving.length === 0) return;
      await Promise.all(moving.map((a) => a.finished.catch(() => undefined)));
    }
    throw new Error("still animating after 20 rounds");
  });
const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const text = (l: Locator) => l.evaluate((e) => `${getComputedStyle(e).color}|${getComputedStyle(e).textDecorationLine}`);
const ring = (l: Locator) => l.evaluate((e) => getComputedStyle(e).boxShadow);
async function threeStates(page: Page, row: Locator, label: string, measure: (l: Locator) => Promise<string>) {
  await page.mouse.move(1, 1);
  await settled(row);
  const rest = await measure(row);
  await row.hover();
  await settled(row);
  const hover = await measure(row);
  expect(hover, `${label}: hover differs from rest`).not.toBe(rest);
  await page.mouse.down();
  await settled(row);
  const pressed = await measure(row);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  expect(pressed, `${label}: pressed differs from rest`).not.toBe(rest);
  expect(pressed, `${label}: pressed differs from hover`).not.toBe(hover);
  await page.mouse.move(1, 1);
}
async function focusRing(page: Page, row: Locator, label: string) {
  await row.evaluate((e) => (e as HTMLElement).blur());
  const rest = await ring(row);
  await row.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(row, `${label}: reached by keyboard`).toBeFocused();
  expect(await ring(row), `${label}: keyboard focus draws a ring`).not.toBe(rest);
}
async function openVisit(page: Page): Promise<{ apptId: string; clientId: string; clientName: string }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const tz = await getStudioTimezone(seed.studioId);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const apptId = await seedFutureAppointmentAt(seed.studioId, ownerId, clientId, tz, "14:00");
  await loginAsOwner(page, seed);
  await page.goto(`/calendar/${apptId}`);
  await expect(page.getByRole("link", { name: "Create treatment plan" })).toBeVisible({ timeout: T });
  const [{ name }] = await sql<{ name: string }>("select name from public.clients where id = $1", [clientId]);
  return { apptId, clientId, clientName: name };
}
function controls(page: Page, clientName: string): Array<[string, Locator, (l: Locator) => Promise<string>]> {
  return [
    ["← Calendar", page.getByRole("link", { name: "← Calendar" }), text],
    ["client name link", page.getByRole("link", { name: clientName, exact: true }).first(), text],
    ["View profile", page.getByRole("link", { name: "View profile" }), bg],
    ["Health & Forms", page.getByRole("link", { name: "Health & Forms" }), bg],
    ["Create treatment plan", page.getByRole("link", { name: "Create treatment plan" }), bg],
    ["+ Chart session", page.getByRole("link", { name: "+ Chart session" }), bg],
  ];
}
async function check(page: Page) {
  const { apptId, clientId, clientName } = await openVisit(page);
  for (const [label, row, measure] of controls(page, clientName)) {
    await row.scrollIntoViewIfNeeded();
    expect(await row.count(), `${label} is present`).toBe(1);
    await threeStates(page, row, label, measure);
    await focusRing(page, row, label);
  }
  await sql("update public.appointments set status = 'completed' where id = $1", [apptId]);
  await page.goto(`/calendar/${apptId}`);
  const start = page.getByRole("link", { name: "Start session" });
  await expect(start).toBeVisible({ timeout: T });
  await expect(start).toHaveAttribute("href", `/clients/${clientId}/sessions/new?appointment_id=${apptId}`);
  await threeStates(page, start, "Start session", bg);
  await focusRing(page, start, "Start session");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}
test("desktop: the appointment page's links show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await check(page);
});
test("390 px: the appointment page's links show hover, pressed and focus, and the page does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page);
});
test.describe("on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the appointment page's buttons and back link are at least 44px tall where the pointer is coarse", async ({ page }) => {
    const { clientName } = await openVisit(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch emulation must be in effect").toBe(true);
    for (const [label, row] of controls(page, clientName).filter(([l]) => l !== "client name link")) {
      await row.scrollIntoViewIfNeeded();
      expect(await row.evaluate((e) => (e as HTMLElement).offsetHeight), `${label}: at least 44px`).toBeGreaterThanOrEqual(44);
    }
  });
});
