import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  getIntakeRow,
  mintIntakeToken,
  seedE2eClient,
  seedE2eIntake,
  seedE2eStudio,
  setIntakeCurrentStep,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { INTAKE_STEPS } from "@/lib/intake/questions";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";

const MOBILE = { width: 390, height: 844 };

const TREATMENT_BODY =
  "WILLOW TREATMENT CONSENT. Electrolysis permanently removes hair by treating each follicle individually. I understand a course of treatment is required and that results vary.";

async function seedLiveTemplate(
  studioId: string,
  formType: "treatment_consent",
  title: string,
  body: string,
): Promise<void> {
  await sql(
    `insert into public.consent_form_templates
       (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1,$2,$3,$4,$5,1,'active',true)`,
    [randomUUID(), studioId, title, body, formType],
  );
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

const MEDICAL_STEP = INTAKE_STEPS.find((s) =>
  s.questions.some((q) => q.key === "medical_conditions"),
)!;

test.describe("diabetes / thyroid subtypes through the real intake UI", () => {
  test("absent until reported, required once reported, retractable, and truthful on review", async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE);

    const seed = await seedE2eStudio();
    await seedLiveTemplate(seed.studioId, "treatment_consent", "Treatment Consent", TREATMENT_BODY);

    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(
      seed.studioId,
      clientId,
      "in_progress",
      answeredQuestionnaire(),
    );
    await setIntakeCurrentStep(intakeId, MEDICAL_STEP.id);

    await page.goto(`/intake/${mintIntakeToken(intakeId)}`);
    await expect(
      page.getByRole("heading", { name: MEDICAL_STEP.title }),
    ).toBeVisible();

    const diabetesOption = page.getByRole("button", { name: "Diabetes", exact: true });
    const thyroidOption = page.getByRole("button", {
      name: "Thyroid disorder (hyper or hypothyroid)",
      exact: true,
    });
    const diabetesSubtype = page.locator('label[for="diabetes_type"]');
    const thyroidSubtype = page.locator('label[for="thyroid_type"]');
    const type1 = page.getByRole("button", { name: "Type 1", exact: true });

    await expect(diabetesOption).toBeVisible();
    await expect(diabetesSubtype).toHaveCount(0);
    await expect(thyroidSubtype).toHaveCount(0);

    await diabetesOption.click();
    await expect(diabetesSubtype).toBeVisible();
    await expect(diabetesSubtype).toContainText("Which type of diabetes?");
    await expect(diabetesSubtype).toContainText("*");
    await expect(thyroidSubtype).toHaveCount(0);

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("#diabetes_type_error")).toHaveText(
      "Please answer this question to continue.",
    );
    await expect(
      page.getByRole("heading", { name: MEDICAL_STEP.title }),
    ).toBeVisible();
    const blocked = await getIntakeRow(intakeId);
    expect(blocked?.status).toBe("in_progress");
    expect(blocked?.responses).not.toHaveProperty("diabetes_type");

    await type1.click();
    await expect(diabetesSubtype).toBeVisible();

    await diabetesOption.click();
    await expect(diabetesSubtype).toHaveCount(0);
    await expect(type1).toHaveCount(0);
    await expect(page.locator("#diabetes_type_error")).toHaveCount(0);

    await diabetesOption.click();
    await expect(diabetesSubtype).toBeVisible();
    await type1.click();

    await thyroidOption.click();
    await expect(thyroidSubtype).toBeVisible();
    await expect(thyroidSubtype).toContainText("Which type of thyroid condition?");
    await page.getByRole("button", { name: "Hypothyroidism", exact: true }).click();

    const advancesToConsent = INTAKE_STEPS.length - MEDICAL_STEP.id + 1;
    for (let i = 0; i < advancesToConsent; i++) {
      await page.getByRole("button", { name: "Continue" }).click();
    }

    await expect(page.getByRole("heading", { name: "Consent forms" })).toBeVisible();
    await expect(page.getByText(TREATMENT_BODY)).toBeVisible();
    await page.getByTestId("intake-consent-agree").check();

    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    const row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    expect(row?.responses.diabetes_type).toBe("type_1");
    expect(row?.responses.thyroid_type).toBe("hypothyroidism");
    expect(row?.responses.medical_conditions).toEqual(
      expect.arrayContaining(["diabetes", "thyroid"]),
    );
    const consent = row?.responses[INTAKE_CONSENT_RESPONSES.id] as {
      forms: Array<Record<string, unknown>>;
    };
    expect(consent.forms).toHaveLength(1);
    expect(consent.forms[0].form_type).toBe("treatment_consent");
    expect(JSON.stringify(consent)).not.toContain("photo_consent");

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    const answerFor = (label: string) =>
      page.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");

    await expect(answerFor("Which type of diabetes?")).toHaveText("Type 1");
    await expect(answerFor("Which type of thyroid condition?")).toHaveText(
      "Hypothyroidism",
    );
    await expect(answerFor("Which type of diabetes?")).not.toHaveText(
      "Not collected on this intake",
    );
  });
});
