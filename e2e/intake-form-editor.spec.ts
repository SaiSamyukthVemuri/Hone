import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eClient, seedE2eStudio, sql } from "./helpers/seed";

// HON-133 / HON-142 P8: an owner adds, edits and reorders studio questions; standard sections stay locked
// with a reason; an intake issued before an edit keeps the wording and order it was issued with.
const T = 20_000;
const SHOTS = process.env.HONE_INTAKE_EDITOR_SHOTS;
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
] as const;

type Pinned = { catalogue_version: string; studio_questions: Array<{ label: string; required: boolean }> };

async function issueIntake(studioId: string, clientId: string) {
  const [row] = await sql<{ questionnaire_snapshot: Pinned | null }>(
    `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning questionnaire_snapshot`,
    [studioId, clientId],
  );
  return row.questionnaire_snapshot;
}

async function atMostTwoLines(page: Page, testIds: string[]) {
  for (const id of testIds) {
    const lines = await page.getByTestId(id).evaluate((el) => {
      const text = el.lastElementChild ?? el;
      return Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight));
    });
    expect(lines, `${id} wraps to at most two lines`).toBeLessThanOrEqual(2);
  }
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}

for (const vp of VIEWPORTS) {
  test(`owner edits intake questions without changing issued intakes (${vp.name})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);
    await page.goto("/settings/forms/intake-preview");

    const medical = page.getByTestId("intake-lock-3");
    await expect(medical).toContainText("Locked", { timeout: T });
    await expect(medical).toContainText("allergies");
    await expect(page.getByTestId("intake-lock-4")).toContainText("Fitzpatrick");

    const add = page.getByRole("button", { name: "+ Add question" });
    await add.click();
    await page.getByLabel("Question 1", { exact: true }).fill("Any events coming up?");
    await add.click();
    await page.getByLabel("Question 2", { exact: true }).fill("Preferred appointment time?");
    await page.getByRole("checkbox", { name: "Required" }).nth(1).check();
    await page.getByRole("button", { name: "Save questions" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved for new intakes." })).toBeVisible({ timeout: T });

    const earlier = await issueIntake(seed.studioId, clientId);
    expect(earlier?.studio_questions.map(q => q.label)).toEqual(["Any events coming up?", "Preferred appointment time?"]);

    await page.getByRole("button", { name: "Move question 2 up" }).click();
    await expect(page.getByLabel("Question 1", { exact: true })).toHaveValue("Preferred appointment time?");
    await page.getByLabel("Question 2", { exact: true }).fill("Any weddings or events coming up?");
    await page.getByRole("button", { name: "Save questions" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved for new intakes." })).toBeVisible({ timeout: T });

    const later = await issueIntake(seed.studioId, clientId);
    expect(later?.studio_questions.map(q => q.label)).toEqual(["Preferred appointment time?", "Any weddings or events coming up?"]);
    expect(later?.catalogue_version).not.toBe(earlier?.catalogue_version);
    const [kept] = await sql<{ questionnaire_snapshot: Pinned }>(
      `select questionnaire_snapshot from public.client_intake_forms
       where studio_id = $1 and questionnaire_snapshot->>'catalogue_version' = $2`,
      [seed.studioId, earlier!.catalogue_version],
    );
    expect(kept.questionnaire_snapshot.studio_questions.map(q => q.label), "the earlier intake keeps its original wording and order")
      .toEqual(["Any events coming up?", "Preferred appointment time?"]);

    await page.reload();
    await expect(page.getByLabel("Question 1", { exact: true })).toHaveValue("Preferred appointment time?", { timeout: T });
    await expect(page.getByText("Your question").first()).toBeAttached();
    await noSideways(page);
    await atMostTwoLines(page, ["studio-questions-help", ...[1, 2, 3, 4, 5].map(n => `intake-lock-${n}`)]);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.getByRole("group", { name: "Studio questions" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/intake-editor-${vp.name}.png`, fullPage: false });
      await medical.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/intake-locked-${vp.name}.png`, fullPage: false });
    }
  });
}
