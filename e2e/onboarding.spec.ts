import { test, expect } from "@playwright/test";
import { seedE2eStudio, setStudioOnboardingV2Enabled, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const WIZARD = '[data-testid="onboarding-wizard"]';

async function seedReadyStudio() {
  const seed = await seedE2eStudio();
  await sql(
    `insert into public.consent_form_templates
       (studio_id, title, description, body, form_type, version, status, is_live)
     values ($1, 'Treatment consent', 'E2E treatment consent', 'E2E treatment consent body', 'treatment_consent', 1, 'active', true)`,
    [seed.studioId],
  );
  return seed;
}

test.describe("onboarding v2 — flag OFF (default) is unchanged", () => {
  test("no wizard, and the legacy getting-started link is shown", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Finish setting up your studio" }),
    ).toHaveCount(0);
    await expect(
      page.getByText(/\d+ of \d+ steps complete/).first(),
    ).toBeVisible();
  });
});

test.describe("onboarding v2 — flag ON", () => {
  test("auto-opens, walks the steps, skips payments, celebrates, completes", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await expect(
      wizard.getByRole("heading", { name: "Welcome to Hone" }),
    ).toBeVisible();
    await expect(wizard.getByText(/Step 1 of 6/)).toBeVisible();

    await wizard.getByRole("button", { name: "Get started" }).click();
    await expect(
      wizard.getByRole("heading", { name: "Create your first service" }),
    ).toBeVisible();
    await expect(wizard.getByText("✓ Done")).toBeVisible();
    await wizard.getByRole("button", { name: "Continue" }).click();

    await expect(
      wizard.getByRole("heading", { name: "Set your availability" }),
    ).toBeVisible();
    await wizard.getByRole("button", { name: "Continue" }).click();

    await expect(
      wizard.getByRole("heading", { name: "Your booking page is live" }),
    ).toBeVisible();
    await expect(wizard.getByText(`/book/${seed.slug}`)).toBeVisible();
    await wizard.getByRole("button", { name: "Continue" }).click();

    await expect(
      wizard.getByRole("heading", { name: "Connect payments (optional)" }),
    ).toBeVisible();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await wizard.getByRole("button", { name: "Go to dashboard" }).click();

    await expect(page.locator(WIZARD)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Finish setting up your studio" }),
    ).toHaveCount(0);
  });

  test("dismiss keeps progress; the pinned card re-opens the wizard", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();

    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    const card = page.getByRole("heading", {
      name: "Finish setting up your studio",
    });
    await expect(card).toBeVisible();

    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
  });

  test("a later INCOMPLETE server model can show the card again", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await wizard.getByRole("button", { name: "Go to dashboard" }).click();
    const card = page.getByRole("heading", {
      name: "Finish setting up your studio",
    });
    await expect(card).toHaveCount(0);

    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);

    await page.locator('[data-testid="dashboard-next-day"]').click();
    await expect(card).toBeVisible();
  });

  test("the celebration is consumed once, and reopening does not replay it", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    const confetti = wizard.locator(".hone-confetti");
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await expect(confetti).not.toHaveCount(0);

    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(
      page.locator(WIZARD).getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
  });

  test("a REFUSED stamp leaves the celebration owed, and it can play again", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();

    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();

    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at ?? null;
      })
      .toBeNull();

    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(
      page.locator(WIZARD).locator(".hone-confetti"),
    ).not.toHaveCount(0);
  });

  test("a retry after a refusal is not spent by the previous showing's close", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();

    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at ?? null;
      })
      .toBeNull();

    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);

    await sql(`update services set active = true where studio_id = $1`, [
      seed.studioId,
    ]);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(
      page.locator(WIZARD).locator(".hone-confetti"),
    ).not.toHaveCount(0);

    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    await expect(
      page.locator(WIZARD).locator(".hone-confetti"),
    ).not.toHaveCount(0);

    await page
      .locator(WIZARD)
      .getByRole("button", { name: "Close setup" })
      .click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
  });

  test("closing before the stamp resolves still settles correctly", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);

    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);

    await page.locator(WIZARD).getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
  });

  test("an incomplete studio cannot consume the celebration early", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);
    await loginAsOwner(page, seed);

    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
    const rows = await sql<{ celebrated_at: string | null }>(
      `select celebrated_at from studio_onboarding where studio_id = $1`,
      [seed.studioId],
    );
    expect(rows[0]?.celebrated_at ?? null).toBeNull();
  });
});

test.describe("onboarding v2 — a request lost in transit", () => {
  test("never escapes as a crash, never replaces the Dashboard, never claims completion", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);

    const reported: string[] = [];
    await page.route("**/monitoring**", async (route) => {
      reported.push(...reportedErrorValues(route.request().postData() ?? ""));
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    const uncaught: string[] = [];
    page.on("pageerror", (e) => uncaught.push(`${e.name}: ${e.message}`));

    await loginAsOwner(page, seed);
    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();

    let lost = 0;
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (req.method() === "POST" && req.headers()["next-action"]) {
        lost += 1;
        return route.abort("failed");
      }
      return route.fallback();
    });
    async function press(name: string | RegExp, scope = wizard) {
      const before = lost;
      await scope.getByRole("button", { name }).click();
      await expect.poll(() => lost, { message: `no write was lost for ${name}` }).toBeGreaterThan(before);
    }

    await press("Get started");
    await expect(wizard.getByRole("heading", { name: "Create your first service" })).toBeVisible();
    await press("Continue");
    await press("Continue");
    await press("Continue");
    await press("Skip for now");
    await expect(wizard.getByRole("heading", { name: "You're ready" })).toBeVisible();
    await press("Close setup");
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await press(/Continue setup|Start setup/, page.locator("body"));
    await expect(wizard).toBeVisible();

    await press("Go to dashboard");
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Finish setting up your studio" })).toBeVisible();
    const [row] = await sql<{ completed_at: string | null }>(
      `select completed_at from studio_onboarding where studio_id = $1`,
      [seed.studioId],
    );
    expect(row?.completed_at ?? null, "a lost completion must not be recorded").toBeNull();

    expect(uncaught).toEqual([]);
    expect(reported.filter((value) => /Failed to fetch/.test(value))).toEqual([]);

    await page.evaluate(() => {
      void Promise.reject(new Error("capture probe"));
    });
    await expect.poll(() => reported, { timeout: 15_000 }).toContain("capture probe");

    await page.unroute("**/*");
    await page.getByRole("button", { name: /Continue setup|Start setup/ }).click();
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Go to dashboard" }).click();
    await expect(page.getByRole("heading", { name: "Finish setting up your studio" })).toHaveCount(0);
    await expect
      .poll(async () => {
        const rows = await sql<{ completed_at: string | null }>(
          `select completed_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.completed_at ?? null;
      })
      .not.toBeNull();
  });
});

function reportedErrorValues(envelope: string): string[] {
  const lines = envelope.split("\n");
  const values: string[] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    let header: { type?: string };
    try {
      header = JSON.parse(lines[i]!);
    } catch {
      break;
    }
    if (header.type !== "event") continue;
    try {
      const event = JSON.parse(lines[i + 1]!) as {
        exception?: { values?: Array<{ value?: string }> };
      };
      for (const v of event.exception?.values ?? []) if (v.value) values.push(v.value);
    } catch {
      // Not a JSON payload, so not an error event.
    }
  }
  return values;
}

test.describe("onboarding v2 — the wizard agrees with the canonical new-client readiness", () => {
  test("no live treatment consent form: the booking step is not done, says so, and the wizard never says you're ready", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Get started" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await expect(wizard.getByRole("heading", { name: "Get your booking page ready" })).toBeVisible();
    await expect(wizard.getByText("Your booking page is live")).toHaveCount(0);
    await expect(wizard.getByText(/not ready for new clients yet/i)).toBeVisible();
    await expect(wizard.getByText("No live treatment consent form.")).toBeVisible();
    await expect(wizard.getByText("✓ Done")).toHaveCount(0);
    await expect(wizard.getByRole("link", { name: "Open setup" })).toHaveAttribute("href", "/settings/consent");
    await expect(wizard.getByRole("link", { name: "Open booking page" })).toHaveCount(0);
    await expect(wizard.getByRole("button", { name: "Continue" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "You're ready" })).toHaveCount(0);

    await wizard.getByRole("button", { name: "Close setup" }).click();
    const row = page.getByRole("listitem").filter({ hasText: "Get your booking page ready" });
    await expect(row.getByRole("link", { name: "Set up" })).toHaveAttribute("href", "/settings/consent");
    await expect(page.getByText("Your booking page is live")).toHaveCount(0);

    await sql(
      `insert into public.consent_form_templates
         (studio_id, title, description, body, form_type, version, status, is_live)
       values ($1, 'Treatment consent', 'E2E treatment consent', 'E2E treatment consent body', 'treatment_consent', 1, 'active', true)`,
      [seed.studioId],
    );
    await page.reload();
    const readyRow = page.getByRole("listitem").filter({ hasText: "Your booking page is live" });
    await expect(readyRow).toBeVisible();
    await expect(readyRow.getByRole("link", { name: "Set up" })).toHaveCount(0);
    await expect(page.getByText("Get your booking page ready")).toHaveCount(0);
  });
});
