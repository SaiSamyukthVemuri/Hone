import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { listMessageIds } from "./helpers/mail";
import { getE2eServiceId, getStudioTimezone, seedE2eClient, seedE2eStudio, sql } from "./helpers/seed";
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
const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const text = (l: Locator) => l.evaluate((e) => `${getComputedStyle(e).color}|${getComputedStyle(e).textDecorationLine}`);
const ring = (l: Locator) => l.evaluate((e) => getComputedStyle(e).boxShadow);
async function threeStates(page: Page, row: Locator, label: string, measure: (l: Locator) => Promise<string> = bg) {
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
type Fixture = { studioId: string; clientEmail: string; mailBefore: string[]; before: Counts };
type Counts = { appointments: number; sms: number; sync: number };
const counts = async (studioId: string): Promise<Counts> => {
  const n = async (table: string) => Number((await sql<{ n: string }>(`select count(*)::text as n from public.${table} where studio_id = $1`, [studioId]))[0].n);
  return { appointments: await n("appointments"), sms: await n("sms_outbound_messages"), sync: await n("calendar_sync_outbox") };
};
async function expectNothingWritten(f: Fixture) {
  expect(await counts(f.studioId), "no appointment was booked and no text or calendar sync was queued").toEqual(f.before);
  expect(await listMessageIds(f.clientEmail), "no email reached the client").toEqual(f.mailBefore);
}
async function openDrawer(page: Page): Promise<{ drawer: Locator; clientName: string; serviceId: string; fixture: Fixture }> {
  const seed = await seedE2eStudio();
  const serviceId = await getE2eServiceId(seed.studioId);
  const { clientId } = await seedE2eClient(seed);
  const [{ name }] = await sql<{ name: string }>("select name from public.clients where id = $1", [clientId]);
  const clientEmail = `quickbook-client-${seed.runId}@harness.local`;
  await sql("update public.clients set email = $2 where id = $1", [clientId, clientEmail]);
  const fixture: Fixture = { studioId: seed.studioId, clientEmail, mailBefore: await listMessageIds(clientEmail), before: await counts(seed.studioId) };
  const tz = await getStudioTimezone(seed.studioId);
  const [{ day }] = await sql<{ day: string }>("select to_char((now() at time zone $1)::date + 7, 'YYYY-MM-DD') as day", [tz]);
  await loginAsOwner(page, seed);
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.goto(`/calendar?view=week&layout=grid&day=${day}`);
    await page.getByRole("button", { name: "Add appointment or block time" }).click();
    await page.getByRole("dialog", { name: "Choose action for selected time" }).getByRole("button", { name: "Book appointment" }).click();
  } else {
    await page.goto(`/calendar?view=week&layout=grid&week=${day}`);
    await page.getByRole("button", { name: `Open quick-book draft for ${day}` }).click();
  }
  const drawer = page.getByRole("dialog", { name: "New appointment" });
  await expect(drawer).toBeVisible({ timeout: T });
  return { drawer, clientName: name, serviceId, fixture };
}
async function walk(page: Page) {
  const { drawer, clientName, serviceId, fixture } = await openDrawer(page);
  const close = drawer.getByRole("button", { name: "Close", exact: true });
  await threeStates(page, close, "Esc (Close)");
  await focusRing(page, close, "Esc (Close)");
  const search = drawer.getByRole("tab", { name: "Search existing" });
  const add = drawer.getByRole("tab", { name: "Add a new client" });
  await expect(search).toHaveAttribute("aria-selected", "true");
  await threeStates(page, add, "unselected client-source tab");
  await focusRing(page, add, "unselected client-source tab");
  await focusRing(page, search, "selected client-source tab");
  await drawer.getByPlaceholder("Find existing client").fill(clientName);
  const row = drawer.getByRole("button", { name: new RegExp(clientName) }).first();
  await expect(row).toBeVisible({ timeout: T });
  await threeStates(page, row, "client result row");
  await focusRing(page, row, "client result row");
  await row.click();
  const change = drawer.getByRole("button", { name: "Change", exact: true });
  await expect(change).toBeVisible({ timeout: T });
  await threeStates(page, change, "Change", text);
  await focusRing(page, change, "Change");
  await drawer.getByRole("combobox").first().selectOption(serviceId);
  const slots = drawer.getByRole("button", { name: SLOT });
  await expect(slots.first()).toBeVisible({ timeout: T });
  const other = slots.nth(1);
  await threeStates(page, other, "time slot");
  await focusRing(page, other, "time slot");
  await slots.first().click();
  await expect(slots.first(), "the picked slot is marked, not only coloured").toHaveAttribute("aria-pressed", "true");
  await expect(other, "an unpicked slot is not").toHaveAttribute("aria-pressed", "false");
  const cancel = drawer.getByRole("button", { name: "Cancel", exact: true });
  await threeStates(page, cancel, "Cancel");
  await focusRing(page, cancel, "Cancel");
  const book = drawer.getByRole("button", { name: /^Book appointment$/ });
  await expect(book).toBeEnabled({ timeout: T });
  await threeStates(page, book, "Book appointment");
  await focusRing(page, book, "Book appointment");
  await expect(drawer, "nothing was booked or closed by the presses").toBeVisible();
  await expectNothingWritten(fixture);
}
test("desktop: the Quick Book drawer's buttons show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await walk(page);
});
test("390 px: the Quick Book drawer's buttons show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walk(page);
});
test("the keyboard stays inside Quick Book, and Escape gives the focus back to what opened it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { drawer, fixture } = await openDrawer(page);
  const inside = () => drawer.evaluate((d) => d.contains(document.activeElement));
  await expect.poll(inside, { message: "the drawer takes the focus when it opens" }).toBe(true);
  const close = drawer.getByRole("button", { name: "Close", exact: true });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  expect(await inside(), "back from the first control").toBe(true);
  await expect(close, "it went round to the last control").not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close, "on from the last control").toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Open quick-book draft for / }).and(page.locator(":focus"))).toHaveCount(1);
  await expectNothingWritten(fixture);
});
test.describe("on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the day buttons of the phone calendar are at least 44px in both directions", async ({ page }) => {
    await loginAsOwner(page, await seedE2eStudio());
    await page.goto("/calendar?view=day");
    const header = page.getByTestId("calendar-mobile-day-header");
    await expect(header).toBeVisible({ timeout: T });
    for (const name of ["Today", "Previous day", "Next day"]) {
      const box = (await header.getByRole("button", { name, exact: true }).boundingBox())!;
      expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
    }
  });
  test("the drawer's buttons are at least 44px tall where the pointer is coarse", async ({ page }) => {
    const { drawer, clientName, serviceId, fixture } = await openDrawer(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch emulation must be in effect").toBe(true);
    const tall = async (l: Locator, label: string) =>
      expect(await l.evaluate((e) => (e as HTMLElement).offsetHeight), `${label}: at least 44px`).toBeGreaterThanOrEqual(44);
    await tall(drawer.getByRole("button", { name: "Close", exact: true }), "Esc (Close)");
    await tall(drawer.getByRole("tab", { name: "Search existing" }), "client-source tab");
    await drawer.getByPlaceholder("Find existing client").fill(clientName);
    await drawer.getByRole("button", { name: new RegExp(clientName) }).first().click();
    await tall(drawer.getByRole("button", { name: "Change", exact: true }), "Change");
    await drawer.getByRole("combobox").first().selectOption(serviceId);
    const slots = drawer.getByRole("button", { name: SLOT });
    await expect(slots.first()).toBeVisible({ timeout: T });
    await tall(slots.first(), "time slot");
    await tall(drawer.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
    await tall(drawer.getByRole("button", { name: /^Book appointment$/ }), "Book appointment");
    await expectNothingWritten(fixture);
  });
});
