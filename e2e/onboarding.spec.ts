import { test, expect, type Locator } from "@playwright/test";
import { seedE2eStudio, setStudioOnboardingV2Enabled, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// Onboarding v2 (migration 0140), proven end to end against the real local
// stack. A seeded studio already has a service + full availability + slug, so
// the three data steps are done. The owner must still confirm a timezone.
// The wizard exercises the welcome → timezone →
// walk → optional-payments-skip → celebration path, the pinned setup card, and
// the dismiss/resume behaviour. The flag-OFF case proves the byte-for-byte
// legacy dashboard.
//
// The admin welcome-email SEND + resend flows (success / rejection / exception /
// retry / in-progress / no-duplicate / no-delivered) are covered end to end via
// the fake-Resend transport in e2e/welcome-email-admin.spec.ts (and the
// studio-create success path in e2e/new-studio-wizard.spec.ts).

const WIZARD = '[data-testid="onboarding-wizard"]';

async function confirmTimezone(wizard: Locator, studioId: string) {
  const picker = wizard.locator('select[name="timezone"]');
  await expect(picker).toBeVisible();
  await expect(wizard.getByText(/Step 2 of 7\b/)).toBeVisible();
  await picker.selectOption("America/Toronto");
  await wizard.getByRole("button", { name: "Confirm timezone", exact: true }).click();
  await expect(wizard.getByRole("heading", { name: "Create your first service" })).toBeVisible();
  const saved = await sql<{ timezone: string; confirmed: boolean }>(
    `select s.timezone, 'timezone' = any(o.completed_steps) as confirmed
       from public.studios s join public.studio_onboarding o on o.studio_id = s.id
      where s.id = $1`, [studioId],
  );
  expect(saved).toEqual([{ timezone: "America/Toronto", confirmed: true }]);
}

async function startAndConfirmTimezone(wizard: Locator, studioId: string) {
  await wizard.getByRole("button", { name: "Get started" }).click();
  await expect(wizard.locator('select[name="timezone"]')).toHaveValue("");
  await confirmTimezone(wizard, studioId);
}

// The wizard now agrees with the canonical new-client readiness, which also asks for a live TREATMENT consent form. The default
// seed has a consultation service, open days and a slug but no such form, so a studio that is genuinely ready needs this one row
// (the same insert the consent settings page makes; no seed helper is changed).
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

test("owner saves real availability, resumes setup and opens the studio calendar", async ({ page }) => {
  const seed = await seedReadyStudio();
  await setStudioOnboardingV2Enabled(seed.studioId, true);
  await sql("delete from public.studio_availability_default where studio_id = $1", [seed.studioId]);
  await loginAsOwner(page, seed);

  const wizard = page.locator(WIZARD);
  await startAndConfirmTimezone(wizard, seed.studioId);
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("link", { name: "Configure availability" }).click();
  await expect(page).toHaveURL(/\/settings\/availability$/);
  await page.getByRole("button", { name: "Weekdays 9–5" }).click();
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(page.getByRole("button", { name: /^(Replace|Applying…)$/ })).toHaveCount(0);

  const hours = await sql<{ day_of_week: number }>(
    "select day_of_week from public.studio_availability_default where studio_id = $1 and is_open and open_time = '09:00' and close_time = '17:00' order by day_of_week",
    [seed.studioId],
  );
  expect(hours.map((day) => day.day_of_week)).toEqual([1, 2, 3, 4, 5]);
  await page.getByRole("link", { name: "Return to studio setup" }).click();
  await expect(wizard).toBeVisible();
  // All required steps now read as complete from the database. Continue from
  // the saved position when the service/availability action won the write race.
  const skip = wizard.getByRole("button", { name: "Skip for now" });
  for (let i = 0; i < 3 && !(await skip.isVisible()); i++) {
    await wizard.getByRole("button", { name: "Continue" }).click();
  }
  await skip.click();
  await wizard.getByRole("button", { name: "Open calendar" }).click();
  await expect(page).toHaveURL(/\/calendar(?:\?|$)/);
  await page.goto("/dashboard");
  await expect(wizard).toHaveCount(0);
  await page.goto("/settings/availability");
  await expect(page.getByRole("link", { name: "Return to studio setup" })).toHaveCount(0);
});

test.describe("onboarding v2 — flag OFF (default) is unchanged", () => {
  test("no wizard, and the legacy getting-started link is shown", async ({
    page,
  }) => {
    const seed = await seedE2eStudio(); // flag defaults OFF
    await loginAsOwner(page, seed);

    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    // No onboarding-v2 wizard or pinned card.
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Finish setting up your studio" }),
    ).toHaveCount(0);
    // The dashboard still names setup progress: the setup guide card while a
    // needed step is left, else the getting-started link. Both say "N of M
    // steps complete", which the header menu link does not.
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

    // Wizard auto-opens at the welcome step.
    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await expect(
      wizard.getByRole("heading", { name: "Welcome to Hone" }),
    ).toBeVisible();
    await expect(wizard.getByText(/Step 1 of 7\b/)).toBeVisible();

    // Get started -> the three required data steps are already satisfied by the
    // seed, so each shows Done + Continue.
    await startAndConfirmTimezone(wizard, seed.studioId);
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
    // The live booking URL is shown for preview/copy.
    await expect(wizard.getByText(`/book/${seed.slug}`)).toBeVisible();
    await wizard.getByRole("button", { name: "Continue" }).click();

    // Optional payments -> skip.
    await expect(
      wizard.getByRole("heading", { name: "Connect payments (optional)" }),
    ).toBeVisible();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    // Success + celebration.
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await wizard.getByRole("button", { name: "Go to dashboard" }).click();

    // Wizard closes and the pinned setup card is gone (onboarding complete).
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

    // Close the overlay -> wizard gone, pinned card remains (progress preserved;
    // the persisted dismissed/resume state is covered by the model unit tests +
    // the studio_onboarding DB test — asserted here is the re-openability).
    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    const card = page.getByRole("heading", {
      name: "Finish setting up your studio",
    });
    await expect(card).toBeVisible();

    // Re-open from the card.
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
  });

  // PERF-01C negative control. The local completion override is a BRIDGE, not a
  // latch: once a server render confirms completion it must retire, so a LATER
  // server model that says incomplete regains authority.
  //
  // Driven through a QUERY-ONLY navigation on purpose. That keeps the same route
  // and therefore the same mounted client component, which is exactly the case a
  // full reload would hide — a remount would clear the flag for the wrong reason
  // and the test would pass without proving anything.
  test("a later INCOMPLETE server model can show the card again", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    // 1-2. Complete onboarding; the surface goes, and the server model agrees.
    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await wizard.getByRole("button", { name: "Go to dashboard" }).click();
    const card = page.getByRole("heading", {
      name: "Finish setting up your studio",
    });
    await expect(card).toHaveCount(0);

    // 3. The override has been retired by the confirmed model. 4. Now make the
    // authoritative model INCOMPLETE again, as another tab would.
    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);

    // 5. Same-route, query-only navigation: the client component survives, so
    // only a retired override lets the server's answer through.
    await page.locator('[data-testid="dashboard-next-day"]').click();
    await expect(card).toBeVisible();
  });

  // PERF-01C negative control. markCelebrationShownAction no longer revalidates
  // the dashboard, so a MOUNTED wizard keeps carrying shouldCelebrate=true. The
  // confetti must still be one-time: closing the success step and reopening it
  // from the pinned card is synchronous and must NOT replay it.
  test("the celebration is consumed once, and reopening does not replay it", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    // Presence, not visibility: the confetti container is `h-0` with
    // `overflow-hidden`, so Playwright cannot call the pieces visible. Whether
    // they are IN THE DOM is exactly what distinguishes a replay from none.
    const confetti = wizard.locator(".hone-confetti");
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    // It plays on the legitimate first completion.
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await expect(confetti).not.toHaveCount(0);

    // The stamp is persisted by the action.
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    // Close WITHOUT completing, then reopen from the pinned card. Same mounted
    // wizard, so shouldCelebrate is still true in its props — the confetti must
    // not return.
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

  // PERF-01C negative control. A celebration the server REFUSED to stamp must
  // stay owed. `markCelebrationShownAction` re-checks the LIVE model and returns
  // not_ready when required setup is no longer green, so the client must not
  // consume a celebration on mere visual playback.
  //
  // The refusal is made deterministic rather than raced: the wizard renders the
  // done step from a model captured BEFORE the services are deactivated, so the
  // confetti mounts from that stale model while the action's own live re-check
  // refuses.
  test("a REFUSED stamp leaves the celebration owed, and it can play again", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();

    // The rendered model still says the celebration is owed; the SERVER is about
    // to disagree.
    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();

    // The stamp is REFUSED, so celebrated_at stays null.
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at ?? null;
      })
      .toBeNull();

    // Closing must NOT consume what the server never recorded: reopening the
    // same mounted wizard still offers the celebration.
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

  // PERF-01C negative control. THE RETRY AFTER A REFUSAL.
  //
  // The browser-observable half of the #658 P3: a celebration the server refused
  // stays owed, the owner reopens, and the RETRY succeeds. The close belonging to
  // the FIRST showing must not combine with the SECOND showing's stamp — or the
  // celebration the owner is looking at right now vanishes before they close it.
  //
  // Determinism: the refusal is forced (services deactivated after the done-step
  // model rendered) and so is the recovery (reactivated before the reopen), so
  // both stamp outcomes are certain. What is NOT pinned here is whether the
  // revalidated model lands while the retry is still in flight; the assertion
  // holds either way. That interleaving is pinned deterministically in
  // tests/lib/onboarding/celebration-machine.test.ts, where it can be written
  // down rather than raced.
  test("a retry after a refusal is not spent by the previous showing's close", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();

    // Force the refusal: the rendered model still says the celebration is owed.
    await sql(`update services set active = false where studio_id = $1`, [
      seed.studioId,
    ]);
    // The stamp reads live readiness when it RUNS, so wait for its refusal to
    // come back before setup turns green again. Polling celebrated_at for null
    // alone passed before the stamp ran; a stamp that ran after the
    // reactivation below succeeded and left nothing owed to the retry.
    let stampRefused!: () => void;
    const refused = new Promise<void>((resolve) => {
      stampRefused = resolve;
    });
    await page.route("**/dashboard", async (route) => {
      if (!route.request().headers()["next-action"]) return route.fallback();
      const response = await route.fetch();
      if ((await response.text()).includes('"not_ready"')) stampRefused();
      await route.fulfill({ response });
    });
    await wizard.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      wizard.getByRole("heading", { name: "You're ready" }),
    ).toBeVisible();
    await refused;
    await page.unroute("**/dashboard");
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at ?? null;
      })
      .toBeNull();

    // The owner closes the refused showing. This is the close that must not
    // outlive its showing.
    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);

    // Setup is genuinely green again, so the server owes the celebration and the
    // retry will succeed.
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

    // The retry lands.
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    // THE ASSERTION. A confirmed stamp alone spends nothing: this showing has not
    // been closed, so the confetti is still owed to the owner. The old close
    // belongs to a showing that is over.
    await expect(
      page.locator(WIZARD).locator(".hone-confetti"),
    ).not.toHaveCount(0);

    // And once THIS showing is closed, it is spent for real.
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

  // PERF-01C negative control. The close may land BEFORE the stamp resolves.
  // Suppression is a conjunction computed during render, so neither ordering has
  // its own branch — this drives the close-first ordering explicitly and asserts
  // the settled outcome is still correct once the stamp is confirmed.
  test("closing before the stamp resolves still settles correctly", async ({
    page,
  }) => {
    const seed = await seedReadyStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Skip for now" }).click();

    // Close IMMEDIATELY — no wait for the heading, the confetti or the action.
    // This is the ordering that also fires dismissOnboardingAction, which DOES
    // revalidate /dashboard: that render can return a model still saying
    // shouldCelebrate=true because the stamp has not committed yet. A model that
    // stale must NOT discard the recorded close, or the conjunction never
    // completes and a reopen replays the confetti.
    await wizard.getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);

    // The stamp still lands: this studio is genuinely complete.
    await expect
      .poll(async () => {
        const rows = await sql<{ celebrated_at: string | null }>(
          `select celebrated_at from studio_onboarding where studio_id = $1`,
          [seed.studioId],
        );
        return rows[0]?.celebrated_at != null;
      })
      .toBe(true);

    // With the stamp confirmed and the wizard closed, reopening does not replay.
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);

    // And again after a second close/reopen: a close discarded by a stale
    // in-flight model would leave the conjunction incomplete and replay here.
    await page.locator(WIZARD).getByRole("button", { name: "Close setup" }).click();
    await expect(page.locator(WIZARD)).toHaveCount(0);
    await page
      .getByRole("button", { name: /Continue setup|Start setup/ })
      .click();
    await expect(page.locator(WIZARD)).toBeVisible();
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
  });

  // PERF-01C negative control. An INCOMPLETE studio can never consume the
  // one-time celebration: the server gate refuses, so the stamp stays absent and
  // the celebration remains owed for when setup is genuinely finished.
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
    // Setup is not green, so no celebration is offered and none is stamped.
    await expect(page.locator(WIZARD).locator(".hone-confetti")).toHaveCount(0);
    const rows = await sql<{ celebrated_at: string | null }>(
      `select celebrated_at from studio_onboarding where studio_id = $1`,
      [seed.studioId],
    );
    expect(rows[0]?.celebrated_at ?? null).toBeNull();
  });
});

// SENTRY-FETCH-01. Every onboarding write is a Server Action, and a Server
// Action is a POST that can be LOST in transit: the browser then rejects the
// invocation with its own `TypeError: Failed to fetch`. A discarded promise
// surfaces as an unhandled rejection that Sentry reports as a crash; an awaited
// one left uncaught reaches the route error boundary, which replaces the whole
// Dashboard. This pins that neither happens to an onboarding write.
//
// Only Server Action POSTs are failed here (route.abort, which Chrome reports
// as "Failed to fetch"). The page, its RSC requests and the Sentry tunnel keep
// working, which is the only shape whose event can reach Sentry at all: a device
// that is fully offline cannot post its own report. Envelopes sent to the
// tunnel are read and answered locally, so this test sees exactly what WOULD
// have been reported and forwards nothing.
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
    let loseWrites = true;
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (loseWrites && req.method() === "POST" && req.headers()["next-action"]) {
        lost += 1;
        return route.abort("failed");
      }
      return route.fallback();
    });
    // Each press below must really have sent a write that was then lost.
    async function press(name: string | RegExp, scope = wizard) {
      const before = lost;
      await scope.getByRole("button", { name }).click();
      await expect.poll(() => lost, { message: `no write was lost for ${name}` }).toBeGreaterThan(before);
    }

    // The best-effort writes: the wizard moves on locally regardless.
    await press("Get started");
    // Discarding a timezone write must not permit progress. Restore the
    // transport just for this confirmation, then lose the remaining writes.
    await wizard.locator('select[name="timezone"]').selectOption("America/Toronto");
    await press("Confirm timezone");
    await expect(wizard.getByRole("alert")).toContainText("couldn’t save your timezone");
    await expect(wizard.getByRole("heading", { name: "Create your first service" })).toHaveCount(0);
    loseWrites = false;
    await confirmTimezone(wizard, seed.studioId);
    loseWrites = true;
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

    // Completion, the one write that is NOT best-effort.
    await press("Go to dashboard");
    await expect(page.locator(WIZARD)).toHaveCount(0);
    // The Dashboard survives the lost request...
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    // ...and nothing was claimed: the server never confirmed, so the card stays.
    await expect(page.getByRole("heading", { name: "Finish setting up your studio" })).toBeVisible();
    const [row] = await sql<{ completed_at: string | null }>(
      `select completed_at from studio_onboarding where studio_id = $1`,
      [seed.studioId],
    );
    expect(row?.completed_at ?? null, "a lost completion must not be recorded").toBeNull();

    // THE SYMPTOM: no unhandled rejection, and no transport failure reported.
    expect(uncaught).toEqual([]);
    expect(reported.filter((value) => /Failed to fetch/.test(value))).toEqual([]);

    // ANTI-VACUITY: the tunnel capture really sees what the page reports. A
    // deliberate unhandled rejection must arrive, or the two empty lists above
    // prove nothing.
    await page.evaluate(() => {
      void Promise.reject(new Error("capture probe"));
    });
    await expect.poll(() => reported, { timeout: 15_000 }).toContain("capture probe");

    // RECOVERY: with the transport back, the same press completes for real.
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

// The exception values inside a Sentry envelope posted to the same-origin
// tunnel: a header line, then item-header / payload line pairs.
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
    // The default seed: a consultation service, open days and a slug, but NO live treatment consent form.
    const seed = await seedE2eStudio();
    await setStudioOnboardingV2Enabled(seed.studioId, true);
    await loginAsOwner(page, seed);

    const wizard = page.locator(WIZARD);
    await expect(wizard).toBeVisible();
    await startAndConfirmTimezone(wizard, seed.studioId);
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await expect(wizard.getByRole("heading", { name: "Get your booking page ready" })).toBeVisible();
    // The page is not live in this state, so the word must be absent: a presence check cannot catch a contradiction.
    await expect(wizard.getByText("Your booking page is live")).toHaveCount(0);
    await expect(wizard.getByText(/not ready for new clients yet/i)).toBeVisible();
    await expect(wizard.getByText("No live treatment consent form.")).toBeVisible();
    await expect(wizard.getByText("✓ Done")).toHaveCount(0);
    await expect(wizard.getByRole("link", { name: "Open setup" })).toHaveAttribute("href", "/settings/consent");
    // No way to share a link or move on as if the studio were ready.
    await expect(wizard.getByRole("link", { name: "Open booking page" })).toHaveCount(0);
    await expect(wizard.getByRole("button", { name: "Continue" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "You're ready" })).toHaveCount(0);

    // The pinned setup card agrees: the booking row is still open and links to the missing piece.
    await wizard.getByRole("button", { name: "Close setup" }).click();
    const row = page.getByRole("listitem").filter({ hasText: "Get your booking page ready" });
    await expect(row.getByRole("link", { name: "Set up" })).toHaveAttribute("href", "/settings/consent");
    await expect(page.getByText("Your booking page is live")).toHaveCount(0);

    // Adding the live form makes the same studio ready, with no other change.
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

test.describe("setup guide: one next step, opened directly", () => {
  test("the dashboard opens the first unfinished step, and the settings page leads on to the next one", async ({ page }) => {
    // The default seed has a service, hours and a slug, but no live treatment consent form and no policies.
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const card = page.getByTestId("setup-guide-card");
    await expect(card.getByText("Next: Policies")).toBeVisible();
    await card.getByRole("button", { name: "Set up consent" }).click();
    await expect(page).toHaveURL(/\/settings\/consent\?setup=policies$/);

    const bar = page.getByTestId("setup-return-bar");
    await bar.getByRole("button", { name: "Next step" }).click();
    await expect(bar.getByText(/^Not finished yet\./)).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/consent\?setup=policies$/);

    await sql(
      `insert into public.consent_form_templates
         (studio_id, title, description, body, form_type, version, status, is_live)
       values ($1, 'Treatment consent', 'E2E treatment consent', 'E2E treatment consent body', 'treatment_consent', 1, 'active', true)`,
      [seed.studioId],
    );
    await bar.getByRole("button", { name: "Next step" }).click();
    await expect(page).toHaveURL(/\/settings\/forms\/cancellation-policy\?setup=policies$/);

    await sql(
      `update public.studios
          set cancellation_policy_text = 'E2E cancellation policy', no_show_policy_text = 'E2E no-show policy'
        where id = $1`,
      [seed.studioId],
    );
    await bar.getByRole("button", { name: "Next step" }).click();
    // Payments come next where this environment can connect Stripe, and are passed over where it cannot.
    await expect(page).toHaveURL(/\?setup=(payments|messages)$/);

    await page.goto("/getting-started");
    const guide = page.getByTestId("setup-guide");
    await expect(guide.locator('[data-step="policies"]')).toContainText("Done");
    await expect(guide.locator('[data-step="test_booking"]')).toContainText("To do");
  });
});
