import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eStudio, sql } from "./helpers/seed";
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
const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color);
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
  await page.mouse.move(1, 1);
  return { rest, hover, pressed };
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
async function check(page: Page, touch: boolean) {
  const seed = await seedE2eStudio();
  const [{ id }] = await sql<{ id: string }>(
    `insert into public.clients (id, studio_id, name, email, phone, preferred_name)
     values (gen_random_uuid(), $1, $2, $3, '604-555-0111', 'Pref') returning id`,
    [seed.studioId, seed.clientName, seed.clientEmail],
  );
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${id}/edit`);
  await expect(page.getByRole("heading", { name: "Edit client" })).toBeVisible({ timeout: T });
  const controls: Array<[string, Locator, (l: Locator) => Promise<string>, boolean]> = [
    ["Save changes", page.getByRole("button", { name: "Save changes" }), bg, true],
    ["Cancel", page.getByRole("link", { name: "Cancel", exact: true }), bg, true],
    ["allergy chip", page.getByRole("button", { name: /^\+ / }).first(), bg, true],
    ["Remove preferred name", page.getByTestId("remove-preferred-name"), color, false],
  ];
  for (const [label, row, measure, distinctPressed] of controls) {
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const floor = label === "allergy chip" ? 32 : touch ? 44 : 0;
    expect(box?.height ?? 0, `${label}: at least ${floor}px tall`).toBeGreaterThanOrEqual(floor);
    const s = await threeStates(page, row, label, measure);
    if (distinctPressed) expect(s.pressed, `${label}: pressed differs from hover`).not.toBe(s.hover);
    await focusRing(page, row, label);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}
test("desktop: the client form's buttons and links show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await check(page, false);
});
test("390 px: the client form's buttons and links show hover, pressed and focus and are 44px tall", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, true);
});
test.describe("on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the allergy chips and the form's buttons are at least 44px tall where the pointer is coarse", async ({ page }) => {
    const seed = await seedE2eStudio();
    const [{ id }] = await sql<{ id: string }>(
      `insert into public.clients (id, studio_id, name, email, phone) values (gen_random_uuid(), $1, $2, $3, '604-555-0111') returning id`,
      [seed.studioId, seed.clientName, seed.clientEmail],
    );
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${id}/edit`);
    await expect(page.getByRole("heading", { name: "Edit client" })).toBeVisible({ timeout: T });
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch emulation must be in effect").toBe(true);
    const chips = page.getByRole("button", { name: /^\+ / });
    const n = await chips.count();
    expect(n, "the allergy chips are present").toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const h = await chips.nth(i).evaluate((e) => (e as HTMLElement).offsetHeight);
      expect(h, `chip ${i}: at least 44px on a coarse pointer`).toBeGreaterThanOrEqual(44);
    }
    for (const el of [page.getByRole("button", { name: "Save changes" }), page.getByRole("link", { name: "Cancel", exact: true })]) {
      expect(await el.evaluate((e) => (e as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(44);
    }
  });
});
