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
  ACKNOWLEDGEMENT_REVIEW_COPY,
  ELECTROLYSIS_ACKNOWLEDGEMENT as CANON,
} from "@/lib/intake/acknowledgements";
import { INTAKE_STEPS } from "@/lib/intake/questions";

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

const ACK_STEP = 5;
const REQUIRED_ERROR = "Please confirm to continue.";

function answeredExceptAcknowledgement(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of INTAKE_STEPS) {
    for (const q of step.questions) {
      if (!q.required) continue;
      if (q.conditional) continue;
      if (q.key === CANON.questionKey) continue;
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

async function seedDraftOnAckStep(
  seed: E2eSeed,
  responses: Record<string, unknown> = {},
): Promise<{ clientId: string; intakeId: string; token: string }> {
  const { clientId } = await seedE2eClient(seed);
  const intakeId = await seedE2eIntake(seed.studioId, clientId, "in_progress", {
    ...answeredExceptAcknowledgement(),
    ...responses,
  });
  await setIntakeCurrentStep(intakeId, ACK_STEP);
  return { clientId, intakeId, token: mintIntakeToken(intakeId) };
}

function ackCheckbox(page: Page): Locator {
  return page.getByRole("checkbox", { name: CANON.wording });
}

function reviewSection(page: Page): Locator {
  return page
    .getByRole("heading", { name: ACKNOWLEDGEMENT_REVIEW_COPY.heading })
    .locator("xpath=ancestor::section[1]");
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

let seed: E2eSeed;

test.beforeAll(async () => {
  seed = await seedE2eStudio();
});

test.describe("D. practitioner review", () => {
  test("D1. renders the STORED wording and version, never today's constant", async ({
    page,
  }) => {
    const OLD_WORDING =
      "Superseded v0 wording: I understand electrolysis takes multiple sessions.";
    const OLD_VERSION = "v0";
    const ACCEPTED_AT = "2026-03-04T15:20:00.000Z";

    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredExceptAcknowledgement(),
      [CANON.questionKey]: true,
      [CANON.id]: {
        id: CANON.id,
        version: OLD_VERSION,
        wording: OLD_WORDING,
        accepted: true,
        accepted_at: ACCEPTED_AT,
      },
    });

    await loginAsOwner(page, seed);

    for (const viewport of [DESKTOP, MOBILE]) {
      await page.setViewportSize(viewport);
      await page.goto(`/clients/${clientId}/intake`);

      const section = reviewSection(page);
      await expect(section).toContainText(
        ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged,
      );
      await expect(section).toContainText(OLD_WORDING);
      await expect(section).toContainText(`Version ${OLD_VERSION}`);
      await expect(section).not.toContainText(CANON.wording);
      await expect(section).not.toContainText(`Version ${CANON.version}`);

      await assertNoHorizontalOverflow(page);
    }

    await expect(reviewSection(page)).toContainText("2026");
    await expect(reviewSection(page)).toContainText(/Mar(ch)?/);
  });

  test("D2. a current-version acceptance renders its date", async ({ page }) => {
    const ACCEPTED_AT = "2026-07-15T12:00:00.000Z";
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "reviewed", {
      ...answeredExceptAcknowledgement(),
      [CANON.questionKey]: true,
      [CANON.id]: {
        id: CANON.id,
        version: CANON.version,
        wording: CANON.wording,
        accepted: true,
        accepted_at: ACCEPTED_AT,
      },
    });

    await loginAsOwner(page, seed);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/clients/${clientId}/intake`);

    const section = reviewSection(page);
    await expect(section).toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged);
    await expect(section).toContainText(CANON.wording);
    await expect(section).toContainText(`Version ${CANON.version}`);
    await expect(section).toContainText("2026");
    await expect(section).toContainText(/Jul(y)?/);
  });

  test("D3. a submitted intake with no record says so NEUTRALLY, never 'predates'", async ({
    page,
  }) => {
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredExceptAcknowledgement(),
    });

    await loginAsOwner(page, seed);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/clients/${clientId}/intake`);

    const section = reviewSection(page);
    await expect(section).toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.notRecorded);
    await expect(section).not.toContainText(
      ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged,
    );
    await expect(section).not.toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.noRecord);
  });

  test("D4. an in-progress intake with no record says NO RECORD", async ({
    page,
  }) => {
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "in_progress", {
      ...answeredExceptAcknowledgement(),
    });

    await loginAsOwner(page, seed);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/clients/${clientId}/intake`);

    const section = reviewSection(page);
    await expect(section).toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.noRecord);
    await expect(section).not.toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.notRecorded);
    await expect(section).not.toContainText(
      ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged,
    );
  });

  test("D5. malformed stored data fails truthfully rather than reading as accepted", async ({
    page,
  }) => {
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredExceptAcknowledgement(),
      [CANON.questionKey]: true,
      [CANON.id]: { id: "something_else", accepted: true },
    });

    await loginAsOwner(page, seed);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/clients/${clientId}/intake`);

    const section = reviewSection(page);
    await expect(section).toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.unreadable);
    await expect(section).not.toContainText(
      ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged,
    );
  });

  test("D6. the section carries the not-consent caveat and offers no way to change the answer", async ({
    page,
  }) => {
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      ...answeredExceptAcknowledgement(),
      [CANON.questionKey]: true,
      [CANON.id]: {
        id: CANON.id,
        version: CANON.version,
        wording: CANON.wording,
        accepted: true,
        accepted_at: "2026-07-15T12:00:00.000Z",
      },
    });

    await loginAsOwner(page, seed);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/clients/${clientId}/intake`);

    const section = reviewSection(page);
    await expect(section).toContainText(ACKNOWLEDGEMENT_REVIEW_COPY.caveat);

    const text = (await section.innerText()).toLowerCase();
    for (const forbidden of [
      "signature on file",
      "signed by",
      "consent given",
      "consent obtained",
      "cleared to treat",
      "clearance to treat",
      "safe to treat",
      "approved to treat",
    ]) {
      expect(text, `review section must not claim "${forbidden}"`).not.toContain(
        forbidden,
      );
    }

    await expect(section.locator("input, textarea, select, button")).toHaveCount(
      0,
    );
  });
});
