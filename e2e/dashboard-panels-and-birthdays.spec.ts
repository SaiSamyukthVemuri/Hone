import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eIntake, seedE2eMember, seedE2eDashboardMemoryClient, seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { showOverview } from "./helpers/overview";

const T = 20_000;
const control = (page: Page) => page.getByTestId("needs-attention-collapse");
const birthdays = (page: Page) => page.getByTestId("dashboard-birthdays");
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;
const noSidewaysPage = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function setCollapsed(page: Page, collapsed: boolean) {
  const open = String(!collapsed);
  await expect(async () => {
    if ((await control(page).getAttribute("aria-expanded")) !== open) await control(page).click();
    await expect(control(page)).toHaveAttribute("aria-expanded", open, { timeout: 1_000 });
  }).toPass({ timeout: T });
}
async function savedAfter(page: Page, press: () => Promise<void>) {
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/dashboard", { timeout: T });
  await press();
  await saved;
}

async function seedDay(birthdayCount: number) {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: "Avoid the jawline PANELCAUTION", nextVisitNote: "One step lower" });
  await seedE2eIntake(seed.studioId, clientId, "submitted");
  const [{ day }] = await sql<{ day: string }>(`select to_char(now() at time zone timezone, 'YYYY-MM-DD') as day from public.studios where id = $1`, [seed.studioId]);
  const today = Number(day.slice(8));
  for (let i = 0; i < birthdayCount; i += 1) {
    const on = i === birthdayCount - 1 ? today : ((today + i) % 28) + 1;
    await sql(`insert into public.clients (id, studio_id, name, email, date_of_birth) values ($1,$2,$3,$4,$5)`, [
      randomUUID(), seed.studioId, `Birthday Client ${i}`, `birthday-${randomUUID()}@harness.local`, `1990-${day.slice(5, 7)}-${String(on).padStart(2, "0")}`,
    ]);
  }
  return seed;
}

test("birthdays stand in one row under the greeting, whatever the overview shows, on every screen", async ({ page }) => {
  const seed = await seedDay(9);
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  for (const size of [{ width: 1280, height: 800 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await expect(birthdays(page)).toBeVisible({ timeout: T });
    const row = await box(page, "[data-testid=dashboard-birthdays]");
    const heading = await box(page, "h1");
    const today = await box(page, "#appointments");
    expect(row.y, `${size.width}: under the heading`).toBeGreaterThan(heading.y);
    expect(row.y + row.height, `${size.width}: above Today`).toBeLessThanOrEqual(today.y);
    expect(row.height, `${size.width}: compact`).toBeLessThanOrEqual(64);
    expect(await noSidewaysPage(page), `${size.width}: only the row moves sideways`).toBe(true);
  }
  await expect(birthdays(page).getByRole("link")).toHaveCount(9);
  await expect(birthdays(page).getByRole("listitem").first()).toContainText("Today");
  const last = birthdays(page).getByRole("link").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });
  await showOverview(page);
  await expect(birthdays(page)).toHaveCount(1);
  expect((await box(page, "[data-testid=dashboard-birthdays]")).y).toBeLessThan((await box(page, "[data-testid=dashboard-tiles]")).y);
  await birthdays(page).getByRole("link").first().click();
  await expect(page).toHaveURL(/\/clients\/[0-9a-f-]+\?tab=personal/, { timeout: T });
});

test("Needs attention collapses, gives Today the width, and remembers it for each person", async ({ page, browser }) => {
  const seed = await seedDay(0);
  const colleague = await seedE2eMember(seed);
  await loginAsOwner(page, seed);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/dashboard");
  await expect(birthdays(page)).toHaveCount(0);
  const item = page.locator("#needs-attention-list [data-attention-client]").first();
  await expect(item).toBeVisible({ timeout: T });
  const words = await page.locator("#needs-attention-list").innerText();
  const before = { today: await box(page, "#appointments"), control: (await control(page).boundingBox())! };

  await savedAfter(page, () => setCollapsed(page, true));
  await expect(item).toBeHidden();
  const wide = await box(page, "#appointments");
  expect(wide.width).toBeGreaterThan(before.today.width + 200);
  expect(Math.abs(wide.y - before.today.y), "Today does not move up or down").toBeLessThanOrEqual(1);
  await expect(page.locator("#needs-attention").getByTestId("needs-attention-count")).toContainText(/\d+ items? waiting/);
  await expect(page.getByTestId("overview-toggle")).toHaveAttribute("aria-expanded", "false");

  await test.step("after a refresh and in a new sign-in", async () => {
    await page.reload();
    await expect(control(page)).toHaveAttribute("aria-expanded", "false", { timeout: T });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    await expect(control(page)).toHaveAttribute("aria-expanded", "false", { timeout: T });
  });
  await test.step("a colleague on the same device has their own", async () => {
    await loginByMagicLink(page, colleague.email);
    await page.goto("/dashboard");
    await expect(control(page)).toHaveAttribute("aria-expanded", "true", { timeout: T });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    await expect(control(page)).toHaveAttribute("aria-expanded", "false", { timeout: T });
  });
  await test.step("the keyboard opens it again, and every item is still there", async () => {
    await control(page).focus();
    await savedAfter(page, () => page.keyboard.press("Enter"));
    await expect(control(page)).toHaveAttribute("aria-expanded", "true");
    await expect(control(page)).toBeFocused();
    await expect(item).toBeVisible({ timeout: T });
    expect(await page.locator("#needs-attention-list").innerText()).toBe(words);
    const [{ status }] = await sql<{ status: string }>(`select status from public.client_intake_forms where studio_id = $1`, [seed.studioId]);
    expect(status, "collapsing resolved nothing").toBe("submitted");
  });
  await test.step("tablet and phone: the whole bar opens it, with room for a finger", async () => {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() });
    const phone = await context.newPage();
    for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
      await phone.setViewportSize(size);
      await phone.goto("/dashboard");
      await setCollapsed(phone, true);
      await phone.locator("#needs-attention").scrollIntoViewIfNeeded();
      const bar = await box(phone, "#needs-attention");
      expect(bar.height).toBeGreaterThanOrEqual(44);
      expect(bar.height).toBeLessThanOrEqual(72);
      expect(await noSidewaysPage(phone)).toBe(true);
      await phone.touchscreen.tap(bar.x + 40, bar.y + bar.height / 2);
      await expect(control(phone)).toHaveAttribute("aria-expanded", "true", { timeout: T });
    }
    await context.close();
  });
});
