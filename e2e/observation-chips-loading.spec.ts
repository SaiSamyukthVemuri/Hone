import { test, expect } from "@playwright/test";
import { getSessionObservations, seedE2eStudio, seedE2eDraftSessionWithObservations } from "./helpers/seed";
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
    const area = page.getByTestId(`area-section-${plain.blockId}`);
    await expect(area.getByText(note, { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const label of [...labels, "Slight edema"]) {
      await expect(area.getByText(label, { exact: true })).toHaveCount(0);
    }
    expect(await getSessionObservations(plain.sessionId)).toEqual([
      { id: plain.entryId, comments: note, observation_chips: [] },
    ]);
  });

  await test.step("structured observations still render as pills with canonical wording", async () => {
    await page.goto(`/clients/${recorded.clientId}/sessions/${recorded.sessionId}`);
    const area = page.getByTestId(`area-section-${recorded.blockId}`);
    await expect(area.getByText("tender near jaw", { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const label of labels) {
      await expect(area.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(area.getByText("Slight edema", { exact: true })).toHaveCount(0);
    expect(await getSessionObservations(recorded.sessionId)).toEqual([
      { id: recorded.entryId, comments: "tender near jaw", observation_chips: ["Coarse hair", "Slight edema", "Lots of anagen"] },
    ]);
  });
});
