import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  seedE2eClient,
  seedE2eIntake,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";

const DESKTOP = { width: 1280, height: 800 };

const PHOTO_BODY = "WILLOW PHOTO CONSENT. We photograph treatment areas to track progress.";

async function seedPhotoTemplate(
  studioId: string,
  opts: { title?: string; isLive?: boolean; body?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into public.consent_form_templates
       (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1,$2,$3,$4,'photo_consent',1,'active',$5)`,
    [
      id,
      studioId,
      opts.title ?? "Photo Consent",
      opts.body ?? PHOTO_BODY,
      opts.isLive ?? true,
    ],
  );
  return id;
}

const seedLivePhotoTemplate = (studioId: string) => seedPhotoTemplate(studioId);

async function seedPortalSignature(
  seed: E2eSeed,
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
            encode(digest(t.title || E'\\n---\\n' || t.body || E'\\n---\\n' || t.version::text, 'sha256'), 'hex'),
            'Dana Reyes', $4
       from public.consent_form_templates t
      where t.id = $3`,
    [seed.studioId, clientId, templateId, response],
  );
}

function submittedResponses() {
  return {
    has_allergies: "no",
    hair_growth_duration: "1_3_years",
    [INTAKE_CONSENT_RESPONSES.id]: {
      version: 1,
      forms: [
        {
          template_id: "legacy-treatment",
          form_type: "treatment_consent",
          template_version: 1,
          title_snapshot: "Treatment Consent",
          body_snapshot: "The treatment consent text the client read at the time.",
          template_hash: "hash-treatment-v1",
          response: "accepted",
          response_label_snapshot: null,
          responded_at: "2026-08-08T10:00:00.000Z",
        },
        {
          template_id: "legacy-photo",
          form_type: "photo_consent",
          template_version: 1,
          title_snapshot: "Photo Consent (as asked during intake)",
          body_snapshot: "The photo consent text the client read at the time.",
          template_hash: "hash-photo-v1",
          response: "denied",
          response_label_snapshot: "I do NOT consent to photographs.",
          responded_at: "2026-08-08T10:00:00.000Z",
        },
      ],
    },
  };
}

test.describe("practitioner View intake shows recorded consent", () => {
  test("Health & Forms -> View intake: health answers, historical intake consent, and CURRENT portal photo status", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", submittedResponses());

    const photoTemplateId = await seedLivePhotoTemplate(seed.studioId);
    await seedPortalSignature(seed, clientId, photoTemplateId, "accepted");

    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}`);
    await page.getByRole("button", { name: "Health & Forms" }).click();
    await expect(page).toHaveURL(/tab=health/);
    await page.getByRole("link", { name: /View intake/ }).click();
    await page.waitForURL(`**/clients/${clientId}/intake`);

    await expect(page.getByText("Consent forms").first()).toBeVisible();
    const grid = page.locator("dl");
    await expect(grid.first()).toBeVisible();

    const recorded = page.getByTestId("intake-review-consent-form");
    await expect(recorded).toHaveCount(1);
    await expect(recorded.filter({ hasText: "Treatment Consent" })).toContainText(
      "Acknowledged",
    );

    const portal = page.getByTestId("review-portal-photo-consent");
    await expect(portal).toBeVisible();
    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent granted",
    );
    await expect(portal).toContainText("Current portal response");
    await expect(portal).not.toContainText("Recorded with this intake");

    const history = page.getByTestId("consent-history-block");
    await history.locator("> summary").click();
    const historyEntry = page.getByTestId("consent-history-entry");
    await expect(historyEntry).toHaveCount(1);
    await expect(historyEntry).toContainText(
      "Photo Consent (as asked during intake)",
    );
    await expect(historyEntry).toContainText("Denied");
    await expect(historyEntry).toContainText("Recorded with this intake");
    await historyEntry.locator("summary").click();
    await expect(historyEntry).toContainText(
      "The photo consent text the client read at the time.",
    );

    await portal.getByRole("button", { name: "View signed form" }).click();
    await expect(portal).toContainText(PHOTO_BODY);

    await expect(
      page.getByTestId("intake-review-consent-form").first(),
    ).not.toContainText("Signed");
  });

  test("portal DENY reads as a completed denial, never as missing", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
    });
    const photoTemplateId = await seedLivePhotoTemplate(seed.studioId);
    await seedPortalSignature(seed, clientId, photoTemplateId, "denied");

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent denied",
    );
    const portal = page.getByTestId("review-portal-photo-consent");
    await expect(portal).not.toContainText("Not completed");
    await expect(portal).not.toContainText("Not signed");
  });

  test("no portal answer reads as Not completed — never as denied", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
    });
    await seedLivePhotoTemplate(seed.studioId);

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Not completed",
    );
    await expect(
      page.getByTestId("review-portal-photo-consent"),
    ).not.toContainText("Consent denied");
  });
});

test.describe("View intake reports only forms the client can reach", () => {
  test("an ACTIVE but NOT LIVE photo form produces no portal status at all", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
    });
    await seedPhotoTemplate(seed.studioId, { isLive: false });

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    await expect(page.getByText("Consent forms").first()).toBeVisible();
    await expect(
      page.getByTestId("review-portal-photo-consent"),
    ).toHaveCount(0);
    await expect(page.getByTestId("review-portal-photo-status")).toHaveCount(0);
  });

  test("TWO live photo forms render independently, with their own answers", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
    });
    const first = await seedPhotoTemplate(seed.studioId, {
      title: "Photo use consent",
    });
    const second = await seedPhotoTemplate(seed.studioId, {
      title: "Treatment photography authorization",
    });
    await seedPortalSignature(seed, clientId, first, "denied");
    await seedPortalSignature(seed, clientId, second, "accepted");

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    const rows = page.getByTestId("review-portal-photo-consent");
    await expect(rows).toHaveCount(2);
    await expect(
      rows.filter({ hasText: "Photo use consent" }),
    ).toContainText("Consent denied");
    await expect(
      rows.filter({ hasText: "Treatment photography authorization" }),
    ).toContainText("Consent granted");
    await expect(
      rows.filter({ hasText: "Photo use consent" }),
    ).not.toContainText("Consent granted");
  });

  test("a hidden form alongside a live one leaves only the live one", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
    });
    await seedPhotoTemplate(seed.studioId, {
      title: "Retired photo form",
      isLive: false,
    });
    await seedPhotoTemplate(seed.studioId, { title: "Photo use consent" });

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    const rows = page.getByTestId("review-portal-photo-consent");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Photo use consent");
    await expect(rows).not.toContainText("Retired photo form");
  });
});

const LONG_TREATMENT_BODY = [
  "TREATMENT CONSENT AND RISK DISCLOSURE.",
  "1. NATURE OF TREATMENT. Electrolysis permanently destroys the hair follicle.",
  "2. RISKS. Temporary redness, swelling, scabbing and pigment change may occur.",
  "3. AFTERCARE. Avoid sun exposure and heat for 48 hours following treatment.",
  "4. RESULTS. Multiple sessions are required; individual outcomes vary.",
].join("\n\n");

const LONG_PHOTO_BODY = [
  "PHOTOGRAPHIC CONSENT AND MEDIA RELEASE AGREEMENT.",
  "1. PURPOSE. Clinical photographs document treatment progress over time.",
  "2. STORAGE. Images are retained in the clinical record for seven years.",
  "3. DISCLOSURE. Images are not shared with third parties without consent.",
  "4. WITHDRAWAL. You may withdraw this consent at any time in writing.",
  "5. MARKETING. Separate written permission is required for promotional use.",
].join("\n\n");

async function seedIntakeWithPhotoAnswer(
  seed: E2eSeed,
  clientId: string,
  opts: {
    photoTemplateId: string;
    response: "accepted" | "denied";
    respondedAt?: string | null;
    body?: string;
    version?: number;
  },
) {
  const photo: Record<string, unknown> = {
    template_id: opts.photoTemplateId,
    form_type: "photo_consent",
    template_version: opts.version ?? 2,
    title_snapshot: "Photo Consent",
    body_snapshot: opts.body ?? "The photo consent text the client read.",
    template_hash: "hash-photo",
    response: opts.response,
    response_label_snapshot:
      opts.response === "accepted"
        ? "I consent to photographs."
        : "I do NOT consent to photographs.",
  };
  if (opts.respondedAt !== null) {
    photo.responded_at = opts.respondedAt ?? "2026-08-09T15:56:00.000Z";
  }
  await seedE2eIntake(seed.studioId, clientId, "submitted", {
    has_allergies: "no",
    [INTAKE_CONSENT_RESPONSES.id]: { version: 1, forms: [photo] },
  });
}

async function openReview(page: import("@playwright/test").Page, seed: E2eSeed, clientId: string) {
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/intake`);
  await expect(page.getByText("Consent forms").first()).toBeVisible();
}

test.describe("one unmistakable CURRENT consent answer", () => {
  test("CASE 1 — historical ACCEPT + current DENY: the screen says DENIED, once", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: templateId,
      response: "accepted",
      respondedAt: "2026-08-09T15:56:00.000Z",
    });
    await seedPortalSignature(seed, clientId, templateId, "denied");

    await openReview(page, seed, clientId);

    const current = page.getByTestId("consent-current-block");
    await expect(current).toBeVisible();
    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent denied",
    );
    await expect(current).toContainText("Current portal response");
    await expect(current).not.toContainText("Accepted");

    const history = page.getByTestId("consent-history-block");
    await history.locator("> summary").click();
    const entry = page.getByTestId("consent-history-entry");
    await expect(entry).toContainText("Previous response");
    await expect(entry).toContainText("Accepted");
    await expect(entry).toContainText("Recorded with this intake");
    await expect(entry).toHaveAttribute(
      "data-provenance",
      "superseded_by_portal",
    );
    await expect(entry).toContainText("Superseded by a newer portal response");
  });

  test("CASE 2 — historical DENY + current ACCEPT: the screen says GRANTED", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: templateId,
      response: "denied",
    });
    await seedPortalSignature(seed, clientId, templateId, "accepted");

    await openReview(page, seed, clientId);

    const current = page.getByTestId("consent-current-block");
    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent granted",
    );
    await expect(current).not.toContainText("Denied");

    await page.getByTestId("consent-history-block").locator("> summary").click();
    await expect(page.getByTestId("consent-history-entry")).toContainText(
      "Denied",
    );
  });

  test("CASE 3 — same answer twice still yields exactly ONE current answer", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: templateId,
      response: "accepted",
    });
    await seedPortalSignature(seed, clientId, templateId, "accepted");

    await openReview(page, seed, clientId);

    await expect(page.getByTestId("review-portal-photo-consent")).toHaveCount(1);
    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent granted",
    );
    await page.getByTestId("consent-history-block").locator("> summary").click();
    await expect(page.getByTestId("consent-history-entry")).toHaveCount(1);
  });

  test("CASE 4 — a live portal form with NO answer is Not completed, not inherited consent", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: templateId,
      response: "accepted",
    });

    await openReview(page, seed, clientId);

    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Not completed",
    );
    const current = page.getByTestId("consent-current-block");
    await expect(current).not.toContainText("Consent granted");
    await expect(current).not.toContainText("Accepted");

    await page.getByTestId("consent-history-block").locator("> summary").click();
    const entry = page.getByTestId("consent-history-entry");
    await expect(entry).toContainText("Accepted");
    await expect(entry).toHaveAttribute("data-provenance", "no_longer_collected");
    await expect(entry).not.toContainText("Superseded");
  });

  test("CASE 5 — no live photo form at all invents no portal requirement", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: "legacy-photo-template",
      response: "accepted",
    });

    await openReview(page, seed, clientId);

    await expect(page.getByTestId("review-portal-photo-consent")).toHaveCount(0);
    await expect(page.getByTestId("review-portal-photo-status")).toHaveCount(0);
    await page.getByTestId("consent-history-block").locator("> summary").click();
    await expect(page.getByTestId("consent-history-entry")).toContainText(
      "Accepted",
    );
  });

  test("CASE 6 — two live photo templates keep two independent current answers", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const docs = await seedPhotoTemplate(seed.studioId, {
      title: "Photo documentation",
    });
    const marketing = await seedPhotoTemplate(seed.studioId, {
      title: "Marketing photography",
    });
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: marketing,
      response: "accepted",
    });
    await seedPortalSignature(seed, clientId, docs, "denied");
    await seedPortalSignature(seed, clientId, marketing, "accepted");

    await openReview(page, seed, clientId);

    const rows = page.getByTestId("review-portal-photo-consent");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "Photo documentation" })).toContainText(
      "Consent denied",
    );
    await expect(rows.filter({ hasText: "Marketing photography" })).toContainText(
      "Consent granted",
    );
    await expect(
      rows.filter({ hasText: "Photo documentation" }),
    ).not.toContainText("Consent granted");

    await page.getByTestId("consent-history-block").locator("> summary").click();
    const entry = page.getByTestId("consent-history-entry");
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAttribute(
      "data-provenance",
      "superseded_by_portal",
    );
  });

  test("CASE 7 — long legal text never dominates the scan view", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedE2eIntake(seed.studioId, clientId, "submitted", {
      has_allergies: "no",
      [INTAKE_CONSENT_RESPONSES.id]: {
        version: 1,
        forms: [
          {
            template_id: "tmpl-treatment",
            form_type: "treatment_consent",
            template_version: 1,
            title_snapshot: "Treatment Consent",
            body_snapshot: LONG_TREATMENT_BODY,
            template_hash: "hash-treatment",
            response: "accepted",
            response_label_snapshot: null,
            responded_at: "2026-08-09T15:56:00.000Z",
          },
          {
            template_id: templateId,
            form_type: "photo_consent",
            template_version: 2,
            title_snapshot: "Photo Consent",
            body_snapshot: LONG_PHOTO_BODY,
            template_hash: "hash-photo",
            response: "accepted",
            response_label_snapshot: "I consent to photographs.",
            responded_at: "2026-08-09T15:56:00.000Z",
          },
        ],
      },
    });
    await seedPortalSignature(seed, clientId, templateId, "denied");

    await openReview(page, seed, clientId);

    await expect(page.getByTestId("review-portal-photo-status")).toBeVisible();
    await expect(page.getByTestId("review-portal-photo-status")).toHaveText(
      "Consent denied",
    );
    await expect(page.getByTestId("consent-current-status")).toHaveText(
      "Acknowledged",
    );

    const bodies = page.getByTestId("intake-consent-record-body");
    await expect(bodies).not.toHaveCount(0);
    const count = await bodies.count();
    for (let i = 0; i < count; i += 1) {
      await expect(bodies.nth(i)).not.toBeVisible();
    }
    await expect(
      page.getByText("PHOTOGRAPHIC CONSENT AND MEDIA RELEASE"),
    ).not.toBeVisible();
    await expect(
      page.getByText("TREATMENT CONSENT AND RISK DISCLOSURE"),
    ).not.toBeVisible();

    await page.getByTestId("consent-history-block").locator("> summary").click();
    await page
      .getByTestId("consent-history-entry")
      .locator("summary")
      .click();
    await expect(
      page
        .getByTestId("consent-history-entry")
        .getByTestId("intake-consent-record-body"),
    ).toContainText("PHOTOGRAPHIC CONSENT AND MEDIA RELEASE");
  });
});

test.describe("mobile — the current answer is reachable without hunting", () => {
  test("current photo status renders above any historical consent text at 390px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const templateId = await seedLivePhotoTemplate(seed.studioId);
    await seedIntakeWithPhotoAnswer(seed, clientId, {
      photoTemplateId: templateId,
      response: "accepted",
      body: LONG_PHOTO_BODY,
    });
    await seedPortalSignature(seed, clientId, templateId, "denied");

    await openReview(page, seed, clientId);

    const status = page.getByTestId("review-portal-photo-status");
    await expect(status).toBeVisible();
    await expect(status).toHaveText("Consent denied");

    const statusBox = await status.boundingBox();
    const historyBox = await page
      .getByTestId("consent-history-block")
      .boundingBox();
    expect(statusBox).not.toBeNull();
    expect(historyBox).not.toBeNull();
    expect(statusBox!.y).toBeLessThan(historyBox!.y);

    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflows).toBe(false);

    const section = await page.getByTestId("consent-current-block").boundingBox();
    expect(section).not.toBeNull();
    expect(statusBox!.y - section!.y).toBeLessThan(844);
  });
});
