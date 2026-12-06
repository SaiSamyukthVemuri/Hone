import { test, expect, type Page } from "@playwright/test";

import {
  seedE2eStudio,
  getCancellationToken,
  getClientIdByEmail,
  getAppointmentsForClient,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment } from "./helpers/flows";

const T = 20_000;
const HINT = "#reschedule-submit-blocked";

async function bookAndTokenise(page: Page, seed: E2eSeed): Promise<string> {
  await bookAppointment(page, seed);
  const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
  const appts = await getAppointmentsForClient(seed.studioId, clientId);
  const confirmed = appts.filter((a) => a.status === "confirmed");
  expect(confirmed.length).toBe(1);
  const token = (await getCancellationToken(seed.studioId, confirmed[0].id))!;
  expect(token).toBeTruthy();
  return token;
}

const submitBtn = (page: Page) =>
  page.getByRole("button", { name: /Confirm new time|Rescheduling/ });
const slotButtons = (page: Page) =>
  page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });

test.describe("UI-03 the reschedule submit explains itself", () => {
  test("no time picked: the button is disabled AND says what to do", async ({ page }) => {
    const seed = await seedE2eStudio();
    const token = await bookAndTokenise(page, seed);
    await page.goto(`/reschedule/${token}`);

    const btn = submitBtn(page);
    await expect(btn).toBeVisible({ timeout: T });

    await expect(btn).toBeDisabled();

    await expect(page.locator(HINT)).toHaveText("Pick a time first.");

    const describedBy = await btn.getAttribute("aria-describedby");
    expect(describedBy).toBe("reschedule-submit-blocked");
  });

  test("picking a time clears the reason and enables the control", async ({ page }) => {
    const seed = await seedE2eStudio();
    const token = await bookAndTokenise(page, seed);
    await page.goto(`/reschedule/${token}`);
    await expect(submitBtn(page)).toBeVisible({ timeout: T });

    const slots = slotButtons(page);
    await expect(slots.first()).toBeVisible({ timeout: T });
    await slots.first().click();

    const btn = submitBtn(page);
    await expect(btn).toBeEnabled();

    await expect(page.locator(HINT)).toHaveCount(0);
    expect(await btn.getAttribute("aria-describedby")).toBeNull();
  });

  test("the hint contributes NO layout to the button — measured by removing it", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const token = await bookAndTokenise(page, seed);
    await page.goto(`/reschedule/${token}`);

    const btn = submitBtn(page);
    await expect(btn).toBeVisible({ timeout: T });
    await expect(page.locator(HINT)).toHaveCount(1);

    const order = await btn.evaluate((el) => {
      const b = (el as HTMLElement).getBoundingClientRect();
      const hint = document.getElementById("reschedule-submit-blocked");
      if (!hint) return null;
      const h = hint.getBoundingClientRect();
      return { buttonBottom: b.bottom, hintTop: h.top, gap: h.top - b.bottom };
    });
    expect(order, "hint must exist for the ordering check").not.toBeNull();
    expect(order!.hintTop).toBeGreaterThanOrEqual(order!.buttonBottom);
    expect(order!.gap).toBeLessThan(48);

    const delta = await btn.evaluate((el) => {
      const e = el as HTMLElement;
      const read = () => ({
        w: e.offsetWidth,
        h: e.offsetHeight,
        top: e.offsetTop,
        left: e.offsetLeft,
        page: document.body.scrollHeight,
      });
      const before = read();
      const hint = document.getElementById("reschedule-submit-blocked");
      if (!hint) return { found: false, before, after: before };
      hint.remove();
      void e.offsetHeight;
      return { found: true, before, after: read() };
    });

    expect(delta.found, "the hint must be present to measure").toBe(true);

    expect({ ...delta.after, page: 0 }).toEqual({ ...delta.before, page: 0 });
    expect(delta.after.page).toBeLessThanOrEqual(delta.before.page);
  });

  test("on a 390px viewport the reason is visible without horizontal scroll", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const seed = await seedE2eStudio();
    const token = await bookAndTokenise(page, seed);
    await page.goto(`/reschedule/${token}`);

    await expect(submitBtn(page)).toBeVisible({ timeout: T });
    await expect(page.locator(HINT)).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
