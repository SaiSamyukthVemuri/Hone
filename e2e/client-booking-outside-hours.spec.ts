import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eClient, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.describe("out-of-hours booking on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true });
  test("owner books an out-of-hours appointment from the client page", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);
    await page.getByRole("button", { name: /^Book appointment$/i }).click();
    const overrideToggle = page.getByLabel(/Book outside your normal availability/i);
    await expect(overrideToggle).toBeVisible({ timeout: 20_000 });
    await overrideToggle.check();
    await expect(
      page.getByText(/This time is outside your normal availability/i),
    ).toBeVisible();
    await page.locator('input[type="date"]').fill("2099-06-15");
    await page.locator('input[type="time"]').fill("23:30");
    await page.getByLabel(/I confirm I want to book this out-of-hours time/i).check();
    await page.getByRole("button", { name: /Book out-of-hours/i }).click();
    await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/, { timeout: 20_000 });
  });
});

const DAY = "2099-06-15";

async function bookOutOfHours(page: Page, clientId: string, time: string) {
  await page.goto(`/clients/${clientId}`);
  await page.getByRole("button", { name: /^Book appointment$/i }).click();
  const overrideToggle = page.getByLabel(/Book outside your normal availability/i);
  await expect(overrideToggle).toBeVisible({ timeout: 20_000 });
  await overrideToggle.check();
  await page.locator('input[type="date"]').fill(DAY);
  await page.locator('input[type="time"]').fill(time);
  await page.getByLabel(/I confirm I want to book this out-of-hours time/i).check();
  await page.getByRole("button", { name: /Book out-of-hours/i }).click();
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
]) {
  test.describe(`HON-301 same-day warning (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("staff booking a second same-day appointment see both times, keep both, and it books", async ({ page }, testInfo) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eClient(seed);
      await loginAsOwner(page, seed);

      await bookOutOfHours(page, clientId, "08:00");
      await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/, { timeout: 20_000 });

      await bookOutOfHours(page, clientId, "23:30");
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible({ timeout: 20_000 });
      await expect(dialog).toContainText("This client already has an appointment on Monday, June 15");
      const lines = dialog.getByTestId("same-day-warning");
      await expect(lines).toContainText("11:30 PM");
      await expect(lines).toContainText("8:00 AM");
      const booked = async () =>
        Number((await sql<{ n: string }>("select count(*)::text as n from public.appointments where client_id = $1 and status = 'confirmed'", [clientId]))[0].n);
      expect(await booked(), "nothing is booked while the warning is open").toBe(1);
      await dialog.screenshot({ path: testInfo.outputPath(`same-day-warning-${viewport.width}.png`) });

      await expect(dialog.getByRole("button", { name: "Choose another time" })).toBeVisible();
      await dialog.getByRole("button", { name: "Keep both appointments" }).click();
      await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/, { timeout: 20_000 });
      expect(await booked(), "Keep both books the second appointment").toBe(2);
    });
  });
}
