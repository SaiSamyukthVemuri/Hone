import { test, expect, type Page } from "@playwright/test";
import { getSessionBlockCount, seedE2eDraftElectrolysisSession, seedE2eMember, seedE2eStudio } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

const T = 20_000;
const NOTE = "Synthetic unsaved note: start lower next time";
const kept = (page: Page) => page.getByTestId("kept-block-draft");
const notes = (page: Page) => page.getByTestId("additional-notes");
const storedText = (page: Page) => page.evaluate(() => JSON.stringify({ ...window.sessionStorage }));

test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

test("unsaved settings-block text is offered after a reload, restored without saving, and never reaches the next practitioner on the same tab", async ({ page }) => {
  test.setTimeout(180_000);
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await loginAsOwner(page, seed);

  await test.step("the text comes back only when asked for, and nothing is saved by restoring it", async () => {
    await page.goto(url);
    await notes(page).fill(NOTE);
    await expect.poll(() => storedText(page), { timeout: T }).toContain(NOTE);
    await page.reload();
    await expect(kept(page)).toHaveAttribute("data-restorable", "true", { timeout: T });
    await expect(notes(page)).toHaveValue("");
    for (const id of ["kept-block-draft-restore", "kept-block-draft-discard"]) {
      expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId("kept-block-draft-restore").click();
    await expect(notes(page)).toHaveValue(NOTE);
    await expect(kept(page)).toHaveCount(0);
    expect(await getSessionBlockCount(sessionId)).toBe(0);
    expect(page.url()).not.toContain("Synthetic");
  });

  await test.step("a different practitioner signing in on this tab gets neither the offer nor the text", async () => {
    await page.context().clearCookies();
    await loginByMagicLink(page, member.email);
    await expect.poll(() => storedText(page), { timeout: T }).not.toContain(NOTE);
    await page.goto(url);
    await expect(notes(page)).toBeVisible({ timeout: T });
    await expect(notes(page)).toHaveValue("");
    await expect(kept(page)).toHaveCount(0);
  });

  await test.step("saving clears the kept text", async () => {
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await notes(page).fill(NOTE);
    await page.getByTestId("save-treatment-area").click();
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    expect(await getSessionBlockCount(sessionId)).toBe(1);
    expect(await storedText(page)).not.toContain(NOTE);
    await page.reload();
    await expect(page.getByTestId("add-settings-block-cta")).toBeVisible({ timeout: T });
    await expect(kept(page)).toHaveCount(0);
  });
});
