import { test, expect } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftSessionWithObservations } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test("mobile charts show literal notes and only explicitly recorded observations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = await seedE2eStudio();
  const note = "Coarse hair, Slight edema, tender near jaw, Lots of anagen";
  const labels = ["Coarse hair", "Slight swelling (edema)", "Lots of anagen"];
  const plain = await seedE2eDraftSessionWithObservations(seed, note);
  const recorded = await seedE2eDraftSessionWithObservations(seed, "tender near jaw", [
    "Coarse hair", "Slight edema", "Lots of anagen",
  ]);
  await loginAsOwner(page, seed);

  await test.step("a comma-separated note stays intact without adding findings", async () => {
    await page.goto(`/clients/${plain.clientId}/sessions/${plain.sessionId}`);
    await expect(page.getByText(note, { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const label of [...labels, "Slight edema"]) {
      await expect(page.getByText(label, { exact: true })).toHaveCount(0);
    }
  });

  await test.step("structured observations still render as pills with canonical wording", async () => {
    await page.goto(`/clients/${recorded.clientId}/sessions/${recorded.sessionId}`);
    await expect(page.getByText("tender near jaw", { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const label of labels) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
  });
});
