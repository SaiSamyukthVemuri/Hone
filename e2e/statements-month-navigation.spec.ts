import { test, expect, type Page } from "@playwright/test";

import { loginAsOwner } from "./helpers/flows";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const label = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

let seed: E2eSeed;
test.beforeAll(async () => {
  seed = await seedE2eStudio();
  await sql(`insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'CA','cad','operator','synthetic e2e')`, [seed.studioId]);
});

const picker = (page: Page) => page.getByRole("form", { name: "Choose a month" }).locator('input[type="month"]');
const urlMonth = (page: Page) => new URL(page.url()).searchParams.get("month");

async function expectAllAgree(page: Page, ym: string, why: string) {
  await expect.poll(() => urlMonth(page), { message: `${why}: address bar`, timeout: 20_000 }).toBe(ym);
  await expect(picker(page), `${why}: picker`).toHaveValue(ym, { timeout: 20_000 });
  await expect(page.getByRole("main"), `${why}: month named on the page`).toContainText(label(ym), { timeout: 20_000 });
}

for (const base of ["/financials/statement", "/financials/statements"]) {
  test.describe(`month controls on ${base}`, () => {
    test("pick a month, then press Previous: the picker, the heading and the address bar agree", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto(`${base}?month=2026-03`);
      await expectAllAgree(page, "2026-03", "start");

      await picker(page).fill("2026-01");
      await expectAllAgree(page, "2026-01", "after picking January");

      await page.getByRole("link", { name: "Previous month" }).click();
      await expectAllAgree(page, "2025-12", "after Previous");

      await page.getByRole("link", { name: "Next month" }).click();
      await expectAllAgree(page, "2026-01", "after Next");
      await page.getByRole("link", { name: "Next month" }).click();
      await expectAllAgree(page, "2026-02", "after Next again");
    });

    test("back, forward and reload keep all three in step", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto(`${base}?month=2026-03`);
      await picker(page).fill("2026-01");
      await expectAllAgree(page, "2026-01", "picked");
      await page.getByRole("link", { name: "Previous month" }).click();
      await expectAllAgree(page, "2025-12", "previous");

      await page.goBack();
      await expectAllAgree(page, "2026-01", "back once");
      await page.goBack();
      await expectAllAgree(page, "2026-03", "back twice");
      await page.goForward();
      await expectAllAgree(page, "2026-01", "forward once");
      await page.reload();
      await expectAllAgree(page, "2026-01", "reload");
    });
  });
}
