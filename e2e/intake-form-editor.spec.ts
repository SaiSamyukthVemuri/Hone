import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eClient, seedE2eStudio, sql } from "./helpers/seed";

// HON-133 / HON-142 P8 / 0503: an owner adds and reorders their own questions; with the per-studio rollout they also
// reword, hide and reorder the open standard questions, preview the draft, publish and restore defaults. Locked
// questions show why. Every intake keeps the copy it was issued with.
const T = 20_000;
const SHOTS = process.env.HONE_INTAKE_EDITOR_SHOTS;
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
] as const;
const HAIR_GROWTH = "How long has hair growth been a concern?";

type Item = { key: string; label?: string; hidden?: true };
type Copy = { schema_version: number; catalogue_version: string; section_order: string[]; questions: Record<string, Item[]> };

async function issueIntake(studioId: string, clientId: string) {
  const [row] = await sql<{ id: string; questionnaire_snapshot: Copy }>(
    `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning id, questionnaire_snapshot`,
    [studioId, clientId],
  );
  return row;
}
const own = (copy: Copy) => (copy.questions.treatment ?? []).filter(i => i.key.startsWith("studio_")).map(i => i.label);

async function atMostTwoLines(page: Page, testIds: string[]) {
  for (const id of testIds) {
    const lines = await page.getByTestId(id).evaluate((el) =>
      Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    expect(lines, `${id} wraps to at most two lines`).toBeLessThanOrEqual(2);
  }
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}

const published = (page: Page, text: string) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible({ timeout: T });

for (const vp of VIEWPORTS) {
  test(`owner customizes the intake form without changing issued intakes (${vp.name})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);
    await page.goto("/settings/forms/intake-preview");

    // Without the rollout: own questions only, standard questions untouched.
    await expect(page.getByTestId("intake-section-treatment")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("intake-question-address")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore defaults" })).toHaveCount(0);
    const add = page.getByRole("button", { name: "+ Add question" });
    await add.click();
    await page.getByLabel("Your question").nth(0).fill("Any events coming up?");
    await add.click();
    await page.getByLabel("Your question").nth(1).fill("Preferred appointment time?");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page, "Published for new intakes.");
    const first = await issueIntake(seed.studioId, clientId);
    expect(first.questionnaire_snapshot.schema_version).toBe(3);
    expect(own(first.questionnaire_snapshot)).toEqual(["Any events coming up?", "Preferred appointment time?"]);

    // With the rollout for this studio only.
    await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'intake_customization' and mode = 'off'`);
    await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('intake_customization', $1) on conflict do nothing`, [seed.studioId]);
    await page.reload();
    await expect(page.getByTestId("intake-lock-has_allergies")).toContainText("Locked", { timeout: T });
    await expect(page.getByTestId("intake-question-has_allergies").getByRole("textbox")).toHaveCount(0);
    await expect(page.getByTestId("intake-lock-fitz_eye_color")).toContainText("Fitzpatrick");

    await page.getByTestId("intake-question-address").getByRole("checkbox", { name: "Hide" }).check();
    await page.getByLabel(`Wording for ${HAIR_GROWTH}`).fill("How long have you been dealing with unwanted hair?");
    await page.getByTestId("intake-question-skin_sensitivity").getByRole("checkbox", { name: "Required" }).check();
    await page.getByRole("button", { name: "Move Medical section up" }).click();
    await page.getByRole("button", { name: "Move Any events coming up? down" }).click();

    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const preview = page.getByTestId("intake-draft-preview");
    await expect(preview).toContainText("How long have you been dealing with unwanted hair?");
    await expect(preview.getByText("Address", { exact: true })).toHaveCount(0);
    await expect(preview.getByText(/Step 2 of 5/)).toContainText("Medical");

    await noSideways(page);
    await atMostTwoLines(page, ["intake-editor-help", "intake-lock-has_allergies", "intake-lock-fitz_eye_color", "intake-lock-legal_name"]);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.getByTestId("intake-section-personal").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/intake-customize-${vp.name}.png` });
      await page.getByTestId("intake-question-has_allergies").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/intake-customize-locked-${vp.name}.png` });
      await preview.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/intake-customize-preview-${vp.name}.png` });
    }

    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page, "Published for new intakes.");
    const second = await issueIntake(seed.studioId, clientId);
    const copy = second.questionnaire_snapshot;
    expect(copy.section_order).toEqual(["personal", "medical", "treatment", "skin", "acknowledgements"]);
    expect(copy.questions.personal.find(i => i.key === "address")).toEqual({ key: "address", hidden: true });
    expect(own(copy)).toEqual(["Preferred appointment time?", "Any events coming up?"]);

    await page.getByRole("button", { name: "Restore defaults" }).click();
    await page.getByRole("button", { name: "Restore and publish" }).click();
    await published(page, "Defaults restored for new intakes.");
    const third = await issueIntake(seed.studioId, clientId);
    expect(third.questionnaire_snapshot.section_order).toEqual(["personal", "treatment", "medical", "skin", "acknowledgements"]);
    expect(third.questionnaire_snapshot.questions.personal).toBeUndefined();
    expect(own(third.questionnaire_snapshot)).toEqual(["Preferred appointment time?", "Any events coming up?"]);

    const kept = await sql<{ id: string; questionnaire_snapshot: Copy }>(
      `select id, questionnaire_snapshot from public.client_intake_forms where id = any($1::uuid[])`, [[first.id, second.id]],
    );
    const byId = new Map(kept.map(r => [r.id, r.questionnaire_snapshot]));
    expect(byId.get(first.id), "the first intake keeps its copy").toEqual(first.questionnaire_snapshot);
    expect(byId.get(second.id), "the customized intake keeps its copy").toEqual(copy);
    const [{ count }] = await sql<{ count: number }>(
      `select count(*)::int as count from public.studio_intake_form_versions where studio_id = $1`, [seed.studioId]);
    expect(count).toBe(3);
  });
}
