import { test, expect } from "@playwright/test";
import { seedE2eStudio, seedE2eClient } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
test.use({ viewport: { width: 390, height: 844 }, isMobile: true });
test("owner books an out-of-hours appointment from the client page", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?book=1`);
  await page.waitForURL((url) => !url.searchParams.has("book"));
  await expect(page.getByRole("heading", { name: "Book appointment" })).toBeVisible();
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
