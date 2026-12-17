import { createHash } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getOwnerPractitionerId, seedE2eStudio, sql } from "./helpers/seed";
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
const ring = (l: Locator) => l.evaluate((e) => getComputedStyle(e).boxShadow);
const hashOf = async (practitionerId: string) =>
  (await sql<{ h: string | null }>("select calendar_feed_token_hash as h from public.practitioners where id = $1", [practitionerId]))[0]?.h ?? null;
async function threeStates(page: Page, row: Locator, label: string) {
  await page.mouse.move(1, 1);
  await settled(row);
  const rest = await bg(row);
  const restText = await row.evaluate((e) => getComputedStyle(e).textDecorationLine + getComputedStyle(e).color);
  await row.hover();
  await settled(row);
  const hover = await bg(row);
  const hoverText = await row.evaluate((e) => getComputedStyle(e).textDecorationLine + getComputedStyle(e).color);
  expect(hover !== rest || hoverText !== restText, `${label}: hover differs from rest`).toBe(true);
  await page.mouse.down();
  await settled(row);
  const pressed = await bg(row);
  const pressedText = await row.evaluate((e) => getComputedStyle(e).textDecorationLine + getComputedStyle(e).color);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  expect(pressed !== rest || pressedText !== restText, `${label}: pressed differs from rest`).toBe(true);
  expect(pressed !== hover || pressedText !== hoverText, `${label}: pressed differs from hover`).toBe(true);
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
async function expectNoFeedLink(page: Page) {
  expect(await page.locator("main").innerText(), "no feed link is ever shown").not.toMatch(/calendar-feed\/[^\s]+\.ics/);
}
async function openProfile(page: Page, withFeed: boolean): Promise<{ practitionerId: string; seededHash: string | null }> {
  const seed = await seedE2eStudio();
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  const seededHash = withFeed ? createHash("sha256").update(`e2e-seeded-feed-${seed.runId}`).digest("hex") : null;
  if (seededHash) await sql("update public.practitioners set calendar_feed_token_hash = $2 where id = $1", [practitionerId, seededHash]);
  await loginAsOwner(page, seed);
  await page.goto("/settings/profile");
  await expect(page.getByRole("heading", { name: "Calendar feed" })).toBeVisible({ timeout: T });
  return { practitionerId, seededHash };
}
const regenerate = (page: Page) => page.getByRole("button", { name: "Regenerate feed URL" });
const disable = (page: Page) => page.getByRole("button", { name: "Disable feed" });
const confirmBtn = (page: Page) => page.getByRole("button", { name: "This will break the old subscribed URL" });
const cancel = (page: Page) => page.getByRole("button", { name: "Cancel", exact: true });
async function walkActive(page: Page) {
  const { practitionerId, seededHash } = await openProfile(page, true);
  await expect(page.getByRole("button", { name: "Generate calendar feed URL" })).toHaveCount(0);
  for (const [label, el] of [["Regenerate feed URL", regenerate(page)], ["Disable feed", disable(page)]] as Array<[string, Locator]>) {
    await el.scrollIntoViewIfNeeded();
    await threeStates(page, el, label);
    await focusRing(page, el, label);
  }
  await regenerate(page).click();
  await expect(confirmBtn(page)).toBeVisible({ timeout: T });
  for (const [label, el] of [["This will break the old subscribed URL", confirmBtn(page)], ["Cancel", cancel(page)]] as Array<[string, Locator]>) {
    await el.scrollIntoViewIfNeeded();
    await threeStates(page, el, label);
    await focusRing(page, el, label);
  }
  await expect(confirmBtn(page), "nothing was rotated by the presses").toBeVisible();
  await cancel(page).click();
  await expect(confirmBtn(page)).toHaveCount(0);
  await expectNoFeedLink(page);
  expect(await hashOf(practitionerId), "the seeded feed hash is byte-identical: nothing rotated, disabled or generated").toBe(seededHash);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}
async function walkNeverCreated(page: Page) {
  const { practitionerId } = await openProfile(page, false);
  const generate = page.getByRole("button", { name: "Generate calendar feed URL" });
  await generate.scrollIntoViewIfNeeded();
  await threeStates(page, generate, "Generate calendar feed URL");
  await focusRing(page, generate, "Generate calendar feed URL");
  await expectNoFeedLink(page);
  expect(await hashOf(practitionerId), "no feed was generated").toBeNull();
}
test("desktop: the calendar feed's buttons show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await walkActive(page);
});
test("390 px: the calendar feed's buttons show hover, pressed and focus, and the page does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walkActive(page);
});
test("a studio with no feed: Generate shows hover, pressed and focus and nothing is generated", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walkNeverCreated(page);
});
test.describe("on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the calendar feed's buttons are at least 44px tall where the pointer is coarse", async ({ page }) => {
    const { practitionerId, seededHash } = await openProfile(page, true);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch emulation must be in effect").toBe(true);
    const tall = async (l: Locator, label: string) => {
      await l.scrollIntoViewIfNeeded();
      expect(await l.evaluate((e) => (e as HTMLElement).offsetHeight), `${label}: at least 44px`).toBeGreaterThanOrEqual(44);
    };
    await tall(regenerate(page), "Regenerate feed URL");
    await tall(disable(page), "Disable feed");
    await regenerate(page).click();
    await tall(confirmBtn(page), "This will break the old subscribed URL");
    await tall(cancel(page), "Cancel");
    expect(await hashOf(practitionerId), "the seeded feed hash is byte-identical").toBe(seededHash);
  });
  test("Generate is at least 44px tall where the pointer is coarse", async ({ page }) => {
    const { practitionerId } = await openProfile(page, false);
    const generate = page.getByRole("button", { name: "Generate calendar feed URL" });
    await generate.scrollIntoViewIfNeeded();
    expect(await generate.evaluate((e) => (e as HTMLElement).offsetHeight), "Generate: at least 44px").toBeGreaterThanOrEqual(44);
    expect(await hashOf(practitionerId), "no feed was generated").toBeNull();
  });
});
