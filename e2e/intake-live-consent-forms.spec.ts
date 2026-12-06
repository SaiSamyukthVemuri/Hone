import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  getIntakeRow,
  mintIntakeToken,
  seedE2eClient,
  seedE2eIntake,
  seedE2eStudio,
  setIntakeCurrentStep,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { INTAKE_STEPS, TOTAL_STEPS } from "@/lib/intake/questions";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

const TREATMENT_BODY =
  "WILLOW TREATMENT CONSENT. Electrolysis permanently removes hair by treating each follicle individually. Temporary redness, swelling or scabbing can follow a session. I understand a course of treatment is required and that results vary between individuals.";
const PHOTO_BODY =
  "WILLOW PHOTO CONSENT. We photograph treatment areas before and after sessions to track progress. Photographs are stored in your clinical record. You may accept or decline; declining does not affect your treatment in any way.";

async function seedLiveTemplate(
  studioId: string,
  formType: "treatment_consent" | "photo_consent",
  title: string,
  body: string,
): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into public.consent_form_templates
       (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1,$2,$3,$4,$5,1,'active',true)`,
    [id, studioId, title, body, formType],
  );
  return id;
}

async function studioEditsTemplate(templateId: string, body: string) {
  await sql(
    `update public.consent_form_templates
        set body = $2, version = version + 1
      where id = $1`,
    [templateId, body],
  );
}

async function seedPortalSignature(
  studioId: string,
  clientId: string,
  templateId: string,
  response: "accepted" | "denied",
): Promise<void> {
  await sql(
    `insert into public.client_consent_signatures
       (id, studio_id, client_id, template_id,
        template_title_snapshot, template_body_snapshot,
        template_version, template_hash, signature_name, response)
     select gen_random_uuid(), $1, $2, t.id, t.title, t.body, t.version,
            encode(digest(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text, 'sha256'), 'hex'),
            'Dana Reyes', $4
       from public.consent_form_templates t
      where t.id = $3`,
    [studioId, clientId, templateId, response],
  );
}

async function countSignatures(clientId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int n from public.client_consent_signatures where client_id = $1`,
    [clientId],
  );
  return Number(rows[0]?.n ?? 0);
}

function answeredQuestionnaire(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of INTAKE_STEPS) {
    for (const q of step.questions) {
      if (!q.required || q.conditional) continue;
      if (q.type === "multi_select") out[q.key] = [q.options?.[0]?.value ?? "x"];
      else if (q.type === "checkbox") out[q.key] = true;
      else if (q.type === "single_select") out[q.key] = q.options?.[0]?.value ?? "x";
      else if (q.type === "yes_no") out[q.key] = "no";
      else if (q.type === "date") out[q.key] = "1990-01-01";
      else out[q.key] = "provided";
    }
  }
  return out;
}

async function seedDraftOnLastStep(seed: E2eSeed): Promise<{
  clientId: string;
  intakeId: string;
  token: string;
}> {
  const { clientId } = await seedE2eClient(seed);
  const intakeId = await seedE2eIntake(
    seed.studioId,
    clientId,
    "in_progress",
    answeredQuestionnaire(),
  );
  await setIntakeCurrentStep(intakeId, TOTAL_STEPS);
  return { clientId, intakeId, token: mintIntakeToken(intakeId) };
}

function storedConsent(row: { responses: Record<string, unknown> } | null) {
  return row?.responses?.[INTAKE_CONSENT_RESPONSES.id] as
    | { version: number; forms: Array<Record<string, unknown>> }
    | undefined;
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const o = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(o.scroll).toBeLessThanOrEqual(o.client + 1);
}

test.describe("live consent forms in the intake", () => {
  test("A. real studio forms: treatment blocks until ticked; a live photo form is NOT shown or required", async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE);
    const seed = await seedE2eStudio();
    await seedLiveTemplate(
      seed.studioId,
      "treatment_consent",
      "Treatment Consent",
      TREATMENT_BODY,
    );
    await seedLiveTemplate(
      seed.studioId,
      "photo_consent",
      "Photo Consent",
      PHOTO_BODY,
    );
    const { intakeId, token } = await seedDraftOnLastStep(seed);

    await page.goto(`/intake/${token}`);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(
      page.getByRole("heading", { name: "Consent forms" }),
    ).toBeVisible();
    await expect(page.getByText(TREATMENT_BODY)).toBeVisible();
    await expect(page.getByText(PHOTO_BODY)).toHaveCount(0);
    await expect(page.getByTestId("intake-consent-photo-accepted")).toHaveCount(0);
    await expect(page.getByTestId("intake-consent-photo-denied")).toHaveCount(0);
    const body = (await page.locator("body").innerText()).toLowerCase();
    expect(body).not.toContain("signature");
    expect(body).not.toContain("type your full name");
    await expect(page.locator('input[type="text"]')).toHaveCount(0);

    const agree = page.getByTestId("intake-consent-agree");
    await expect(agree).not.toBeChecked();
    await assertNoHorizontalOverflow(page);

    await page.getByRole("button", { name: "Submit intake" }).click();
    await expect(page.getByTestId("intake-consent-error").first()).toBeVisible();
    expect((await getIntakeRow(intakeId))?.status).toBe("in_progress");

    await agree.check();
    await expect(agree).toBeChecked();

    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    const row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    expect(row?.submitted_at).not.toBeNull();

    const consent = storedConsent(row)!;
    expect(consent.version).toBe(1);
    expect(consent.forms).toHaveLength(1);
    const treatment = consent.forms[0];
    expect(treatment.form_type).toBe("treatment_consent");
    expect(treatment.response).toBe("accepted");
    expect(treatment.body_snapshot).toBe(TREATMENT_BODY);
    expect(JSON.stringify(consent)).not.toContain("photo_consent");
    expect(typeof treatment.responded_at).toBe("string");
    expect(JSON.stringify(consent)).not.toContain("signature_name");

    const sigs = await sql<{ n: string }>(
      `select count(*)::int n from public.client_consent_signatures
        where studio_id = $1`,
      [seed.studioId],
    );
    expect(Number(sigs[0]?.n ?? 0)).toBe(0);
  });

  test("D. a CURRENT portal completion is credited — no duplicate answer demanded", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const treatmentId = await seedLiveTemplate(
      seed.studioId,
      "treatment_consent",
      "Treatment Consent",
      TREATMENT_BODY,
    );
    const photoId = await seedLiveTemplate(
      seed.studioId,
      "photo_consent",
      "Photo Consent",
      PHOTO_BODY,
    );
    const { clientId, intakeId, token } = await seedDraftOnLastStep(seed);

    await seedPortalSignature(seed.studioId, clientId, treatmentId, "accepted");
    await seedPortalSignature(seed.studioId, clientId, photoId, "denied");
    expect(await countSignatures(clientId)).toBe(2);

    await page.goto(`/intake/${token}`);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(
      page.getByRole("heading", { name: "Consent forms" }),
    ).toBeVisible();
    const completed = page.getByTestId("intake-consent-already-completed");
    await expect(completed).toHaveCount(1);
    await expect(page.getByTestId("intake-consent-agree")).toHaveCount(0);
    await expect(page.getByTestId("intake-consent-photo-accepted")).toHaveCount(0);
    await expect(page.getByTestId("intake-consent-photo-denied")).toHaveCount(0);

    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    const row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    expect(storedConsent(row)).toBeUndefined();
    expect(await countSignatures(clientId)).toBe(2);
    const denied = await sql<{ response: string; signature_name: string }>(
      `select response, signature_name from public.client_consent_signatures
        where client_id = $1 and template_id = $2`,
      [clientId, photoId],
    );
    expect(denied[0].response).toBe("denied");
    expect(denied[0].signature_name).toBe("Dana Reyes");
  });

  test("E. the retired #518 acknowledgement is absent, and no legacy key is written", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    await seedLiveTemplate(
      seed.studioId,
      "treatment_consent",
      "Treatment Consent",
      TREATMENT_BODY,
    );
    await seedLiveTemplate(
      seed.studioId,
      "photo_consent",
      "Photo Consent",
      PHOTO_BODY,
    );
    const { intakeId, token } = await seedDraftOnLastStep(seed);

    await page.goto(`/intake/${token}`);

    await expect(
      page.getByRole("heading", { name: "Acknowledgments" }),
    ).toBeVisible();
    await expect(page.locator("#ack_electrolysis_nature")).toHaveCount(0);
    const step5 = (await page.locator("body").innerText()).toLowerCase();
    expect(step5).not.toContain("electrolysis is a course of treatment");
    await expect(page.locator("#ack_accurate")).toHaveCount(1);

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(TREATMENT_BODY)).toBeVisible();
    await page.getByTestId("intake-consent-agree").check();
    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    const row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    expect(row?.responses).not.toHaveProperty("ack_electrolysis_nature");
    expect(row?.responses).not.toHaveProperty("electrolysis_acknowledgement");
    const consent = storedConsent(row)!;
    expect(consent.forms).toHaveLength(1);
    expect(consent.forms[0].form_type).toBe("treatment_consent");
  });

  test("C. a form edited mid-review is refused, then completes against the current version", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const templateId = await seedLiveTemplate(
      seed.studioId,
      "treatment_consent",
      "Treatment Consent",
      TREATMENT_BODY,
    );
    const { intakeId, token } = await seedDraftOnLastStep(seed);

    await page.goto(`/intake/${token}`);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(TREATMENT_BODY)).toBeVisible();

    await page.getByTestId("intake-consent-agree").check();

    const V2 = "WILLOW TREATMENT CONSENT v2. Revised wording the client has not read.";
    await studioEditsTemplate(templateId, V2);

    await page.getByRole("button", { name: "Submit intake" }).click();
    await expect(
      page.getByText("This form changed while you were reviewing it."),
    ).toBeVisible();

    let row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("in_progress");
    const draft = storedConsent(row);
    if (draft) {
      for (const form of draft.forms) {
        expect(form.body_snapshot).not.toBe(V2);
      }
    }

    await page.goto(`/intake/${token}`);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(V2)).toBeVisible();
    await expect(page.getByTestId("intake-consent-agree")).not.toBeChecked();

    await page.getByTestId("intake-consent-agree").check();
    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    const consent = storedConsent(row)!;
    expect(consent.forms[0].body_snapshot).toBe(V2);
    expect(consent.forms[0].template_version).toBe(2);
    expect(consent.forms[0].response).toBe("accepted");
  });
});
