import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  getIntakeRow,
  mintIntakeToken,
  seedE2eClient,
  seedE2eIntake,
  seedE2eStudio,
  setIntakeCurrentStep,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import {
  INTAKE_STEPS,
  PRACTITIONER_ENTERABLE_STEPS,
  TOTAL_STEPS,
} from "@/lib/intake/questions";
import { PRACTITIONER_ASSISTED_ENTRY } from "@/lib/intake/entry-provenance";

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

const PROV_KEY = PRACTITIONER_ASSISTED_ENTRY.id;
const ACK_STEP = TOTAL_STEPS;
const FIRST_STEP = PRACTITIONER_ENTERABLE_STEPS[0].id;
const LAST_ENTERABLE =
  PRACTITIONER_ENTERABLE_STEPS[PRACTITIONER_ENTERABLE_STEPS.length - 1].id;

function answeredQuestionnaire(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of PRACTITIONER_ENTERABLE_STEPS) {
    for (const q of step.questions) {
      if (!q.required || q.conditional) continue;
      if (q.type === "multi_select") out[q.key] = [q.options?.[0]?.value ?? "x"];
      else if (q.type === "single_select") out[q.key] = q.options?.[0]?.value ?? "x";
      else if (q.type === "yes_no") out[q.key] = "no";
      else if (q.type === "date") out[q.key] = "1990-01-01";
      else if (q.key === "email") out[q.key] = "dana@example.test";
      else out[q.key] = "provided";
    }
  }
  return out;
}

function clientOwnedAnswers(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const ackStep = INTAKE_STEPS[INTAKE_STEPS.length - 1];
  for (const q of ackStep.questions) out[q.key] = true;
  return out;
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const o = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(o.scroll).toBeLessThanOrEqual(o.client + 1);
}

async function assertWithinViewport(
  locator: Locator,
  viewportWidth: number,
  label: string,
): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, `${label} should be laid out`).not.toBeNull();
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
  expect(
    box!.x + box!.width,
    `${label} right edge within ${viewportWidth}px`,
  ).toBeLessThanOrEqual(viewportWidth + 1);
  expect(box!.height, `${label} must have height`).toBeGreaterThan(0);
}

function provenanceOf(row: { responses: Record<string, unknown> } | null) {
  return row?.responses?.[PROV_KEY] as Record<string, unknown> | undefined;
}

async function currentStepOf(intakeId: string): Promise<number> {
  const { sql } = await import("./helpers/seed");
  const rows = await sql<{ current_step: number }>(
    `select current_step from public.client_intake_forms where id = $1`,
    [intakeId],
  );
  return rows[0].current_step;
}

let seed: E2eSeed;

test.beforeAll(async () => {
  seed = await seedE2eStudio();
});

test.describe("practitioner-assisted intake", () => {
  test("desktop: record the questionnaire, resume, hand off, client submits, review shows provenance", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(seed.studioId, clientId, "in_progress", {});
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}/intake`);
    const cta = page.getByRole("link", { name: "Complete intake with client" });
    await expect(cta).toBeVisible();
    await cta.click();

    await expect(
      page.getByText("Completing with client", { exact: false }),
    ).toBeVisible();
    const bodyText = (await page.locator("body").innerText()).toLowerCase();
    expect(bodyText).not.toContain("on behalf of");
    expect(bodyText).not.toContain("acting as");
    expect(bodyText).not.toContain("sign for");

    const legalName = page.locator("#legal_name");
    await expect(legalName).toBeVisible();
    await legalName.fill("Dana Reyes");
    await page.locator("#email").fill("dana@example.test");
    await page.locator("#phone").fill("5551230000");
    await page.locator("#date_of_birth").fill("1990-04-02");
    await page.locator("#pronouns").fill("they/them");
    await page.locator("#address").fill("1 Test Street");
    await page.locator("#emergency_contact_name").fill("Sam Reyes");
    await page.locator("#emergency_contact_phone").fill("5559998888");

    await page.getByRole("button", { name: "Continue" }).click();

    await expect
      .poll(async () => (await getIntakeRow(intakeId))?.responses?.legal_name)
      .toBe("Dana Reyes");
    let row = await getIntakeRow(intakeId);
    const prov = provenanceOf(row)!;
    expect(prov, "assisted provenance must be recorded").toBeTruthy();
    expect(prov.mode).toBe("practitioner_assisted");
    expect((prov.started_by as Record<string, unknown>).display_name).toBeTruthy();
    const startedAt = prov.started_at as string;

    await expect(
      page.getByRole("heading", { name: INTAKE_STEPS[1].title }),
    ).toBeVisible();

    await expect(page.locator("#most_recent_method")).toHaveCount(0);
    await page.getByRole("button", { name: "Waxing", exact: true }).click();
    await expect(page.locator("#most_recent_method")).toHaveCount(1);
    await page.getByRole("button", { name: "Waxing", exact: true }).click();
    await expect(page.locator("#most_recent_method")).toHaveCount(0);

    await page.getByRole("button", { name: "Save and leave" }).click();
    await page.waitForURL(`**/clients/${clientId}/intake`);
    await page.getByRole("link", { name: "Complete intake with client" }).click();
    await expect(page.getByText("Completing with client")).toBeVisible();
    await page.getByRole("button", { name: "Back to previous step" }).click();
    await expect(page.locator("#legal_name")).toHaveValue("Dana Reyes");

    await seedResponses(intakeId, answeredQuestionnaire());
    await page.goto(`/clients/${clientId}/intake/assist?intake=${intakeId}`);

    for (let s = FIRST_STEP; s < LAST_ENTERABLE; s += 1) {
      await page.getByRole("button", { name: /Continue|Save and continue/ }).click();
    }
    await page
      .getByRole("button", { name: /Continue|Save and continue/ })
      .click();

    await expect(
      page.getByRole("heading", { name: "Client confirmation required" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Hand to client" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Submit/ })).toHaveCount(0);

    row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("in_progress");
    expect(row?.submitted_at).toBeNull();
    for (const q of INTAKE_STEPS[INTAKE_STEPS.length - 1].questions) {
      expect(
        row?.responses?.[q.key],
        `${q.key} must NOT be ticked by the practitioner`,
      ).toBeUndefined();
    }

    await page.getByRole("button", { name: "Hand to client" }).click();
    await expect
      .poll(
        async () => provenanceOf(await getIntakeRow(intakeId))?.handoff_at,
        { message: "handoff must be stamped server-side" },
      )
      .toBeTruthy();
    await page.waitForURL(/\/intake\/[^/?#]+$/);
    expect(new URL(page.url()).pathname).not.toContain("/clients/");

    row = await getIntakeRow(intakeId);
    const handed = provenanceOf(row)!;
    expect(handed.handoff_at, "handoff must be stamped").toBeTruthy();
    expect(handed.started_at, "started_at must not move").toBe(startedAt);
    expect(await currentStepOf(intakeId)).toBe(ACK_STEP);

    const ackStep = INTAKE_STEPS[INTAKE_STEPS.length - 1];
    await expect(
      page.getByRole("heading", { name: ackStep.title }),
    ).toBeVisible();
    for (const q of ackStep.questions) {
      const box = page.locator(`#${q.key}`);
      await expect(box, `${q.key} must render for the client`).toHaveCount(1);
      await expect(box, `${q.key} must start unticked`).not.toBeChecked();
    }

    for (const q of ackStep.questions) {
      await page.locator(`#${q.key}`).check();
    }
    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    expect(row?.submitted_at).not.toBeNull();
    const after = provenanceOf(row)!;
    expect(after.started_at).toBe(startedAt);
    expect(after.handoff_at).toBe(handed.handoff_at);
    expect(after.started_by).toEqual(handed.started_by);

    await page.goto(`/clients/${clientId}/intake`);
    const entrySection = page
      .getByRole("heading", { name: "Intake entry" })
      .locator("xpath=ancestor::section[1]");
    await expect(entrySection).toBeVisible();
    await expect(entrySection).toContainText(
      "Questionnaire answers were recorded with the client by",
    );
    await expect(
      page.getByRole("heading", { name: "Electrolysis acknowledgement" }),
    ).toBeVisible();
    const reviewText = (await page.locator("body").innerText()).toLowerCase();
    expect(reviewText).not.toContain("on behalf of");
  });

  test("no intake on file: Start intake with client creates one and opens the assisted editor", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const { clientId } = await seedE2eClient(seed);
    expect(await intakesFor(clientId)).toHaveLength(0);

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=health`);

    const cta = page.getByTestId("start-intake-with-client");
    await expect(cta).toBeVisible();
    await expect(cta).toHaveText("Start intake with client");
    await cta.click();

    await page.waitForURL(/\/clients\/[^/]+\/intake\/assist\?intake=/);
    await expect(page.getByText("Completing with client")).toBeVisible();
    await expect(page.locator("#legal_name")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(
      `/clients/${clientId}/intake/assist`,
    );

    const rows = await intakesFor(clientId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("in_progress");
    expect(new URL(page.url()).searchParams.get("intake")).toBe(rows[0].id);

    expect(rows[0].intake_link_last_sent_at).toBeNull();

    const row = await getIntakeRow(rows[0].id);
    expect(row?.submitted_at).toBeNull();
    for (const q of INTAKE_STEPS[INTAKE_STEPS.length - 1].questions) {
      expect(
        row?.responses?.[q.key],
        `${q.key} must not be ticked by starting an intake`,
      ).toBeUndefined();
    }

    await page.goto(`/clients/${clientId}?tab=health`);
    await expect(page.getByTestId("start-intake-with-client")).toHaveCount(0);
    await expect(page.getByText("not yet submitted")).toBeVisible();
    expect(await intakesFor(clientId)).toHaveLength(1);
  });

  test("a submitted intake offers no Start intake with client CTA", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredQuestionnaire(),
      ...clientOwnedAnswers(),
    });
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=health`);

    await expect(
      page.getByRole("heading", { name: "Health intake" }),
    ).toBeVisible();
    await expect(page.getByTestId("start-intake-with-client")).toHaveCount(0);
    expect(await intakesFor(clientId)).toHaveLength(1);
    expect((await getIntakeRow(intakeId))?.status).toBe("submitted");
  });

  test("live consent forms appear only on the client side of the hand-off", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const { randomUUID } = await import("node:crypto");
    const { sql } = await import("./helpers/seed");
    const templateId = randomUUID();
    const CONSENT_BODY =
      "STUDIO TREATMENT CONSENT for the assisted hand-off journey.";
    await sql(
      `insert into public.consent_form_templates
         (id, studio_id, title, body, form_type, version, status, is_live)
       values ($1,$2,'Treatment Consent',$3,'treatment_consent',1,'active',true)`,
      [templateId, seed.studioId, CONSENT_BODY],
    );

    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(
      seed.studioId,
      clientId,
      "in_progress",
      answeredQuestionnaire(),
    );
    await setIntakeCurrentStep(intakeId, LAST_ENTERABLE);
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake/assist?intake=${intakeId}`);

    await expect(page.getByText("Completing with client")).toBeVisible();
    await expect(page.getByTestId("intake-consent-form")).toHaveCount(0);
    await expect(page.getByText(CONSENT_BODY)).toHaveCount(0);

    await page
      .getByRole("button", { name: /Continue|Save and continue/ })
      .click();
    await expect(
      page.getByRole("heading", { name: "Client confirmation required" }),
    ).toBeVisible();
    await expect(page.getByTestId("intake-consent-agree")).toHaveCount(0);

    await page.getByRole("button", { name: "Hand to client" }).click();
    await page.waitForURL(/\/intake\/[^/?#]+$/);

    let row = await getIntakeRow(intakeId);
    expect(row?.responses?.["intake_consent_responses"]).toBeUndefined();

    const ackStep = INTAKE_STEPS[INTAKE_STEPS.length - 1];
    for (const q of ackStep.questions) {
      await page.locator(`#${q.key}`).check();
    }
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByText(CONSENT_BODY)).toBeVisible();
    const agree = page.getByTestId("intake-consent-agree");
    await expect(agree, "must start unticked for the client").not.toBeChecked();
    await agree.check();
    await page.getByRole("button", { name: "Submit intake" }).click();
    await page.waitForURL("**/intake/thank-you");

    row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
    const consent = row?.responses?.["intake_consent_responses"] as {
      forms: Array<Record<string, unknown>>;
    };
    expect(consent.forms).toHaveLength(1);
    expect(consent.forms[0].response).toBe("accepted");
    expect(consent.forms[0].body_snapshot).toBe(CONSENT_BODY);
    expect(provenanceOf(row)?.handoff_at).toBeTruthy();
  });

  test("an ordinary self-completed intake shows no assisted badge", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredQuestionnaire(),
      ...clientOwnedAnswers(),
    });
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake?intake=${intakeId}`);

    await expect(
      page.getByRole("heading", { name: "Health intake" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Intake entry" }),
    ).toHaveCount(0);
    const row = await getIntakeRow(intakeId);
    expect(provenanceOf(row)).toBeUndefined();
  });

  test("a submitted intake offers no assisted entry", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredQuestionnaire(),
      ...clientOwnedAnswers(),
    });
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}/intake?intake=${intakeId}`);
    await expect(
      page.getByRole("link", { name: "Complete intake with client" }),
    ).toHaveCount(0);

    await page.goto(`/clients/${clientId}/intake/assist?intake=${intakeId}`);
    await page.waitForURL(`**/clients/${clientId}/intake`);
    await expect(page.getByText("Completing with client")).toHaveCount(0);

    const row = await getIntakeRow(intakeId);
    expect(row?.status).toBe("submitted");
  });

  test("390px: the assisted editor and the hand-off fit the viewport", async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(
      seed.studioId,
      clientId,
      "in_progress",
      answeredQuestionnaire(),
    );
    await setIntakeCurrentStep(intakeId, LAST_ENTERABLE);
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake/assist?intake=${intakeId}`);

    const banner = page
      .getByText("Completing with client")
      .locator("xpath=ancestor::div[1]");
    await expect(banner).toBeVisible();
    await assertWithinViewport(banner, MOBILE.width, "assisted banner");
    await assertNoHorizontalOverflow(page);

    const indicator = page.getByLabel("Assisted intake progress");
    await assertWithinViewport(indicator, MOBILE.width, "step indicator");

    await page
      .getByRole("button", { name: /Continue|Save and continue/ })
      .click();
    const panel = page
      .getByRole("heading", { name: "Client confirmation required" })
      .locator("xpath=ancestor::section[1]");
    await expect(panel).toBeVisible();
    await assertWithinViewport(panel, MOBILE.width, "hand-off panel");
    await assertNoHorizontalOverflow(page);

    const handButton = page.getByRole("button", { name: "Hand to client" });
    await assertWithinViewport(handButton, MOBILE.width, "hand to client button");
    const box = await handButton.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });

  test("390px: the review page's entry section fits", async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { clientId } = await seedE2eClient(seed);
    const intakeId = await seedE2eIntake(seed.studioId, clientId, "in_progress", {
      ...answeredQuestionnaire(),
      [PROV_KEY]: {
        mode: "practitioner_assisted",
        version: "v1",
        started_at: "2026-08-07T10:00:00.000Z",
        started_by: {
          practitioner_id: "00000000-0000-0000-0000-000000000001",
          display_name: "A Practitioner With A Fairly Long Display Name",
        },
        last_updated_at: "2026-08-07T10:05:00.000Z",
        last_updated_by: {
          practitioner_id: "00000000-0000-0000-0000-000000000002",
          display_name: "Another Practitioner With A Long Name",
        },
        handoff_at: "2026-08-07T10:10:00.000Z",
        handoff_by: {
          practitioner_id: "00000000-0000-0000-0000-000000000002",
          display_name: "Another Practitioner With A Long Name",
        },
      },
    });
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake?intake=${intakeId}`);

    const section = page
      .getByRole("heading", { name: "Intake entry" })
      .locator("xpath=ancestor::section[1]");
    await expect(section).toBeVisible();
    await expect(section).toContainText("A Practitioner With A Fairly Long Display Name");
    await expect(section).toContainText("Another Practitioner With A Long Name");
    await assertWithinViewport(section, MOBILE.width, "intake entry section");
    await assertNoHorizontalOverflow(page);
  });
});

async function intakesFor(clientId: string): Promise<
  Array<{ id: string; status: string; intake_link_last_sent_at: string | null }>
> {
  const { sql } = await import("./helpers/seed");
  return sql<{
    id: string;
    status: string;
    intake_link_last_sent_at: string | null;
  }>(
    `select id, status, intake_link_last_sent_at::text as intake_link_last_sent_at
       from public.client_intake_forms
      where client_id = $1 and deleted_at is null
      order by created_at`,
    [clientId],
  );
}

async function seedResponses(
  intakeId: string,
  responses: Record<string, unknown>,
): Promise<void> {
  const { sql } = await import("./helpers/seed");
  await sql(
    `update public.client_intake_forms
        set responses = coalesce(responses, '{}'::jsonb) || $2::jsonb
      where id = $1`,
    [intakeId, JSON.stringify(responses)],
  );
}
