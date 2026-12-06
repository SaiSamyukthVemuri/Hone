import { test, expect } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftSessionWithLegacyChipEntry } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test("legacy observation chips (stored in comments) render as pills on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftSessionWithLegacyChipEntry(
    seed,
    "Coarse hair, Slight edema, tender near jaw, Lots of anagen",
  );
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);

  for (const chip of ["Coarse hair", "Slight swelling (edema)", "Lots of anagen"]) {
    await expect(page.getByText(chip, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  }
  await expect(page.getByText(/tender near jaw/i).first()).toBeVisible();
});
