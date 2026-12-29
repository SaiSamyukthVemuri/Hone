import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  getOwnerPractitionerId,
  mintIntakeToken,
  seedE2eClient,
  seedE2eIntake,
  seedE2eStudio,
  setIntakeCurrentStep,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { TOTAL_STEPS } from "@/lib/intake/questions";
import { answeredQuestionnaire } from "./helpers/intake-answers";
const MOBILE = { width: 390, height: 844 };
const TREATMENT_BODY = "IDENTITY JOURNEY TREATMENT CONSENT. Synthetic wording for a local browser test.";
type Ident = { studio_id: string; client_id: string; deleted_at: string | null; status: string; revision: number };
async function ident(intakeId: string): Promise<Ident> {
  const rows = await sql<Ident>(
    `select studio_id, client_id, deleted_at::text as deleted_at, status, revision::int as revision
       from public.client_intake_forms where id = $1`,
    [intakeId],
  );
  return rows[0];
}
test("0340 journey: token save, token submit, owner review and notes; the intake keeps its client and studio", async ({
  page,
  browser,
}) => {
  const seed = await seedE2eStudio();
  await sql(
    `insert into public.consent_form_templates (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1, $2, 'Treatment Consent', $3, 'treatment_consent', 1, 'active', true)`,
    [randomUUID(), seed.studioId, TREATMENT_BODY],
  );
  const { clientId } = await seedE2eClient(seed);
  const { clientId: otherClientId } = await seedE2eClient(seed);
  const intakeId = await seedE2eIntake(seed.studioId, clientId, "in_progress", answeredQuestionnaire());
  await setIntakeCurrentStep(intakeId, TOTAL_STEPS);
  const expected = { studio_id: seed.studioId, client_id: clientId, deleted_at: null };
  const start = await ident(intakeId);
  expect(start).toMatchObject({ ...expected, status: "in_progress" });
  const client = await browser.newContext({ viewport: MOBILE });
  const cp = await client.newPage();
  await cp.goto(`/intake/${mintIntakeToken(intakeId)}`);
  await cp.getByRole("button", { name: "Continue" }).click();
  await expect(cp.getByRole("heading", { name: "Consent forms" })).toBeVisible();
  await expect.poll(async () => (await ident(intakeId)).revision).toBeGreaterThan(start.revision);
  expect(await ident(intakeId)).toMatchObject({ ...expected, status: "in_progress" });
  await cp.getByTestId("intake-consent-agree").check();
  await cp.getByRole("button", { name: "Submit intake" }).click();
  await cp.waitForURL("**/intake/thank-you?from=studio");
  expect(await ident(intakeId)).toMatchObject({ ...expected, status: "submitted" });
  await client.close();
  const ownerPractitionerId = await getOwnerPractitionerId(seed.studioId);
  await loginAsOwner(page, seed);
  await page.setViewportSize(MOBILE);
  await page.goto(`/clients/${clientId}/intake`);
  await page.getByTestId("intake-mark-reviewed").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByTestId("intake-reviewed-state")).toBeVisible();
  expect(await ident(intakeId)).toMatchObject({ ...expected, status: "reviewed" });
  const reviewer = await sql<{ reviewed_by: string }>(`select reviewed_by from public.client_intake_forms where id = $1`, [intakeId]);
  expect(reviewer[0].reviewed_by).toBe(ownerPractitionerId);
  await page.getByLabel("Practitioner notes").fill("identity journey note");
  await page.getByTestId("intake-save-notes").click();
  await expect(page.getByTestId("intake-review-hint")).toHaveText("Notes saved.");
  const notes = await sql<{ practitioner_notes: string }>(`select practitioner_notes from public.client_intake_forms where id = $1`, [intakeId]);
  expect(notes[0].practitioner_notes).toBe("identity journey note");
  expect(await ident(intakeId)).toMatchObject({ ...expected, status: "reviewed" });
  const other = await sql<{ n: number }>(`select count(*)::int n from public.client_intake_forms where client_id = $1`, [otherClientId]);
  expect(other[0].n).toBe(0);
});
