import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eDashboardMemoryClient,
  seedE2eMember,
  seedFutureAppointmentAt,
  getStudioTimezone,
  seedE2eStudio,
} from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { closeVisit, openVisit, visitRows } from "./helpers/today-row";
const T = 15_000;
// The owner asked for closed visits that show several at once (22 Dec 2026), so in Compact the last treatment is one press away. In
// Detailed it can be read without a press, as before, and that choice is remembered.
async function expectLastTreatment(page: Page, shot: string) {
  const row = visitRows(page).filter({ has: page.getByTestId("dashboard-memory-compact") }).first();
  const line = row.getByTestId("dashboard-memory-compact");
  const readable = async () => {
    await expect(line).toBeVisible({ timeout: T });
    await expect(line).toContainText("Last treatment:");
    await expect(line).toContainText(/upper lip/i);
    const bodyBox = await row.getByTestId("today-row-body").boundingBox();
    const actionBox = await row.getByRole("link", { name: "Rebook", exact: true }).boundingBox();
    expect(bodyBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    expect(actionBox!.y).toBeGreaterThanOrEqual(bodyBox!.y + bodyBox!.height - 1);
    await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    if (process.env.LT_SHOTS_DIR) await page.screenshot({ path: `${process.env.LT_SHOTS_DIR}/${shot}.png`, fullPage: true });
  };
  await test.step("Compact: one press opens it", async () => {
    await closeVisit(row, T);
    await expect(line).toBeHidden();
    await openVisit(row, T);
    await readable();
  });
  await test.step("Detailed: there without a press, also on the next page load", async () => {
    await closeVisit(row, T);
    await page.getByTestId("today-view").getByRole("button", { name: "Detailed", exact: true }).click();
    await expect(line).toBeVisible();
    await page.goto("/calendar");
    await page.goto("/dashboard");
    await expect(row.getByTestId("today-row-toggle")).toHaveAttribute("aria-expanded", "true", { timeout: T });
    await readable();
  });
}
for (const width of [1280, 390]) {
  test.describe(`the last treatment at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });
    test(`owner reads it with one press, or always in Detailed`, async ({ page }) => {
      const seed = await seedE2eStudio();
      await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
      await loginByMagicLink(page, seed.ownerEmail);
      await page.goto("/dashboard");
      await expectLastTreatment(page, `owner-${width}`);
    });
    test(`practitioner reads it with one press, or always in Detailed`, async ({ page }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
      const member = await seedE2eMember(seed);
      const tz = await getStudioTimezone(seed.studioId);
      await seedFutureAppointmentAt(seed.studioId, member.practitionerId, clientId, tz, "18:00");
      await loginByMagicLink(page, member.email);
      await page.goto("/dashboard");
      await expectLastTreatment(page, `practitioner-${width}`);
    });
  });
}
