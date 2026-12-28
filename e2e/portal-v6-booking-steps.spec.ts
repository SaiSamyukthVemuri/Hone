import { timeFeedback } from "./helpers/interaction-timing";
import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eCardOnFileCapability, seedE2eStudio, sql } from "./helpers/seed";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { INTAKE_STEPS, NONE_VALUE, type Question } from "@/lib/intake/questions";

const COOKIE_NAME = "hone_portal_session";
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "ipad-810", width: 810, height: 1080 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;

async function seedReturningClient(studioId: string): Promise<string> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E Steps Client',$3)`, [
    clientId,
    studioId,
    `steps-${clientId.slice(0, 8)}@harness.local`,
  ]);
  await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [studioId, clientId]);
  return clientId;
}

async function signIn(page: Page, studioId: string, clientId: string) {
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`,
    [studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([{ name: COOKIE_NAME, value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(0);
}

test.describe("Portal V6 booking steps", () => {
  for (const vp of VIEWPORTS) {
    test(`a returning client holds a time, confirms, and is booked (${vp.name})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      expect(await sql(`select booking_steps_v6_enabled from public.studios where id = $1`, [seed.studioId]))
        .toEqual([{ booking_steps_v6_enabled: true }]);
      await sql(`update public.services set price_cents = 12500, sort_order = 10 where studio_id = $1`, [seed.studioId]);
      await sql(`insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active, sort_order)
                 values ($1, 'Second service', 'electrolysis', 30, 1234567, true, 20)`, [seed.studioId]);
      const clientId = await seedReturningClient(seed.studioId);
      await signIn(page, seed.studioId, clientId);

      if (vp.name === "desktop") {
        await page.goto("/portal?view=booking");
        const findTime = page.getByRole("link", { name: "Find a time", exact: true });
        await expect(findTime).toHaveAttribute("href", `/book/${seed.slug}/visit`);
        await expect(page.getByTestId("portal-rebook")).toHaveCount(0);
        await findTime.click();
      } else {
        await page.goto(`/book/${seed.slug}/visit`);
      }
      await expect(page.getByRole("heading", { name: "Book a visit" })).toBeVisible();
      await expect(page.getByText("Choose a time", { exact: true })).toBeVisible();
      const servicePrice = page.getByText("$125 before tax · $0 due today", { exact: true });
      await expect(servicePrice).toBeVisible();
      expect(await page.content()).not.toMatch(/1234567|\$12345\.67/);
      if (vp.name === "desktop") {
        const treatment = page.getByRole("combobox", { name: /^Treatment\b/ });
        await treatment.selectOption({ label: "Second service · 30 min" });
        await expect(page.getByText("$12345.67 before tax · $0 due today", { exact: true })).toBeVisible();
        await treatment.selectOption({ label: `${seed.serviceName} · 30 min` });
        await expect(servicePrice).toBeVisible();
      }
      const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
      await expect(firstTime).toBeVisible({ timeout: 20_000 });
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`visit-${vp.name}.png`), fullPage: true });

      await timeFeedback(page, `portal.slot.${vp.name}`, ':scope[aria-pressed="true"]', () => firstTime.click());
      await expect(firstTime).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Reserve this time" }).click();
      await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
      await expect(page.getByText("Time reserved · Forms pending")).toBeVisible();
      const held = await sql<{ n: number }>(
        `select count(*)::int n from public.public_booking_holds where client_id = $1 and released_at is null and consumed_at is null`,
        [clientId],
      );
      expect(held[0].n).toBe(1);
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`finish-${vp.name}.png`), fullPage: true });

      await expect(servicePrice).toBeVisible();
      expect(await page.content()).not.toMatch(/1234567|\$12345\.67/);
      await expect(page.getByText("America/")).toHaveCount(0);
      await page.goto("/portal");
      await expect(page.getByTestId("portal-open-hold")).toBeVisible();
      await page.getByRole("link", { name: "Finish booking" }).click();
      await expect(page.getByText("Time reserved · Forms pending")).toBeVisible();

      await page.getByLabel(/My health information is accurate/).check();
      const policy = page.getByLabel(/booking policy/);
      if (await policy.count()) await policy.check();
      await expect(page.getByLabel("Type your name to sign")).toHaveCount(0);
      const note = "Please treat my chin and upper lip.";
      await page.getByRole("textbox", { name: "Note for your practitioner (optional)" }).fill(note);
      let confirmationRequests = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === `/book/${seed.slug}/visit/finish`
          && request.headers()["next-action"]) confirmationRequests++;
      });
      await page.getByRole("button", { name: "Confirm booking" }).click();
      try {
        await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
      } catch (error) {
        const [facts] = await sql<{ booked: boolean; consumed: boolean; expired: boolean }>(
          `select exists(select 1 from public.appointments where studio_id=$1 and client_id=$2) as booked,
            exists(select 1 from public.public_booking_holds where studio_id=$1 and client_id=$2 and consumed_at is not null) as consumed,
            exists(select 1 from public.public_booking_holds where studio_id=$1 and client_id=$2 and expires_at <= now()) as expired`,
          [seed.studioId, clientId],
        );
        const hasAlert = (await page.getByRole("alert").allTextContents()).some((text) => text.trim() !== "");
        const ended = await page.getByRole("heading", { name: "Your reserved time has ended" }).isVisible();
        console.info("Portal booking confirmation diagnostic", { viewport: vp.name, confirmationRequests, hasAlert, ended, ...facts });
        throw error;
      }
      await page.screenshot({ path: testInfo.outputPath(`booked-${vp.name}.png`), fullPage: true });

      const rows = await sql<{ status: string; notes: string }>(`select status, notes from public.appointments where studio_id = $1 and client_id = $2`, [seed.studioId, clientId]);
      expect(rows).toEqual([{ status: "confirmed", notes: note }]);
      const consumed = await sql<{ n: number }>(`select count(*)::int n from public.public_booking_holds where client_id = $1 and consumed_at is not null`, [clientId]);
      expect(consumed[0].n).toBe(1);
      await expect(page.getByRole("link", { name: "Manage appointment" })).toHaveAttribute("href", /\/manage\//);
      if (vp.name === "desktop") {
        await page.getByRole("link", { name: "Go to client portal" }).click();
        await expect(page.getByTestId("studio-portal")).toBeVisible();
        await expect(page.getByTestId("portal-open-hold")).toHaveCount(0);
      }
    });
  }

  test("a client who still owes the intake sees it first, and Review & sign only after it", async ({ page }) => {
    const seed = await seedE2eStudio();
    expect(await sql(`select booking_steps_v6_enabled from public.studios where id = $1`, [seed.studioId]))
        .toEqual([{ booking_steps_v6_enabled: true }]);
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E New Steps',$3)`, [clientId, seed.studioId, `steps-new-${clientId.slice(0, 8)}@harness.local`]);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Your intake" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Review & sign" })).toHaveCount(0);
    await expect(page.getByText("Step 1 of 2")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm booking" })).toHaveCount(0);
    expect(await sql(`select 1 from public.appointments where client_id = $1`, [clientId])).toEqual([]);
  });

  test("the finish page asked for six times at once leaves the client one intake and shows it every time", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E One Intake',$3)`, [clientId, seed.studioId, `steps-one-${clientId.slice(0, 8)}@harness.local`]);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page.getByRole("heading", { name: "Your intake" })).toBeVisible({ timeout: 20_000 });
    // Start again without a form, so every one of the six finds none.
    await sql(`update public.client_intake_forms set deleted_at = now() where client_id = $1`, [clientId]);
    const answers = await Promise.all(Array.from({ length: 6 }, () => page.request.get(page.url())));
    expect(answers.map((a) => a.status())).toEqual(Array(6).fill(200));
    expect(await sql(`select status from public.client_intake_forms where client_id = $1 and deleted_at is null`, [clientId]))
      .toEqual([{ status: "in_progress" }]);
    const shown = await page.evaluate(
      (pages) => pages.map((html) => new DOMParser().parseFromString(html, "text/html").querySelector("#finish-intake")?.textContent ?? "no intake part"),
      await Promise.all(answers.map((a) => a.text())),
    );
    expect(shown.map((text) => (text.includes(INTAKE_STEPS[0]!.title) ? "the form" : text))).toEqual(Array(6).fill("the form"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your intake" })).toBeVisible();
  });

  test("with the flag off, the visit page sends the client back to the booking page", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    const clientId = await seedReturningClient(seed.studioId);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    await expect(page).not.toHaveURL(/\/visit/);
    await page.goto("/portal?view=booking");
    await expect(page.getByTestId("portal-rebook")).toBeVisible();
    await expect(page.getByRole("link", { name: "Find a time", exact: true })).toHaveCount(0);
    expect(await sql(`select 1 from public.public_booking_holds where client_id = $1`, [clientId])).toEqual([]);
  });
});

function intakeAnswer(question: Question): unknown {
  switch (question.type) {
    case "checkbox": return true;
    case "yes_no": return "no";
    case "date": return "1990-01-01";
    case "single_select": return question.options?.[0]?.value;
    case "multi_select": return [question.options?.find((option) => option.value === NONE_VALUE)?.value ?? question.options?.[0]?.value];
    default: return "Synthetic answer";
  }
}

// Everything a first visit owes, answered, except the contact details the booking page already holds and one date of birth.
function intakeDraftMissingBirthDate(): Record<string, unknown> {
  const skip = new Set(["legal_name", "email", "phone", "date_of_birth", "referral_source"]);
  return Object.fromEntries(INTAKE_STEPS.flatMap((step) => step.questions)
    .filter((q) => q.required && !q.conditional && !skip.has(q.key))
    .map((q) => [q.key, intakeAnswer(q)]));
}

test.describe("Portal V6 first visit acceptance (HON-142 fixes 1-6)", () => {
  for (const vp of VIEWPORTS) {
    test(`a first-time client books, fixes gaps where they are, signs once and reaches the portal (${vp.name})`, async ({ page, baseURL }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      await sql(`update public.studios set booking_steps_v6_enabled = true, send_confirmation_sms = false,
                   cancellation_policy_text = 'Synthetic cancellation policy.' where id = $1`, [seed.studioId]);
      const [consent] = await sql<{ id: string; version: number }>(
        `insert into public.consent_form_templates (studio_id, title, description, body, form_type, version, status, is_live)
         values ($1, 'Synthetic treatment consent', null, 'Synthetic treatment consent text.', 'treatment_consent', 3, 'active', true)
         returning id, version`, [seed.studioId]);
      const recovery = process.env.HONE_E2E_PORTAL_RECOVERY_MAILBOX;
      const email = vp.name === "desktop" && recovery ? recovery : `v6-acceptance-${randomUUID().slice(0, 8)}@harness.local`;
      const name = "Synthetic First Visit";

      await page.goto(`/book/${seed.slug}`);
      await page.getByRole("button", { name: /new client/i }).click();
      const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
      await expect(firstTime).toBeVisible({ timeout: 20_000 });
      await firstTime.click();

      // Fix 1 and 2: contact details are required, checked before moving on, and the first gap takes focus.
      await expect(page.locator("#first-visit-email")).toHaveAttribute("aria-required", "true");
      await expect(page.locator("#first-visit-phone")).toHaveAttribute("aria-required", "true");
      await page.locator("#first-visit-name").fill(name);
      await page.locator("#first-visit-phone").fill("12");
      // P3: the policy is accepted here; treatment consent waits until after the health questions.
      await expect(page.getByText("Synthetic treatment consent", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Booking policy", { exact: true })).toBeVisible();
      await expect(page.locator("#first-visit-signature")).toHaveCount(0);
      await page.getByRole("button", { name: "Continue to intake" }).click();
      await expect(page.locator("#first-visit-email-error")).toHaveText("Enter your email address.");
      await expect(page.locator("#first-visit-phone-error")).toHaveText("Enter a phone number with at least 7 digits.");
      await expect(page.locator("#first-visit-email")).toBeFocused();
      await expect(page.locator("#first-visit-name")).toHaveValue(name);
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`first-visit-details-${vp.name}.png`), fullPage: true });
      await page.locator("#first-visit-email").fill(email);
      await page.locator("#first-visit-phone").fill("4165550142");
      await page.locator("#first-visit-policy").check();
      await page.getByRole("button", { name: "Continue to intake" }).click();
      await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
      const clients = await sql<{ id: string }>(`select id from public.clients where studio_id = $1 and normalized_email = $2`, [seed.studioId, email]);
      expect(clients, "one client for the address").toHaveLength(1);
      const clientId = clients[0]!.id;

      // A draft parked on the last step with an earlier answer missing.
      await sql(`update public.client_intake_forms set responses = $2::jsonb, current_step = $3
                  where client_id = $1 and status = 'in_progress' and deleted_at is null`,
        [clientId, JSON.stringify(intakeDraftMissingBirthDate()), INTAKE_STEPS.length]);
      await page.reload();
      await expect(page.getByRole("heading", { name: "Review & sign" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirm appointment" })).toHaveCount(0);
      await page.getByRole("button", { name: "Continue to review" }).click();
      await expect(page.locator("#date_of_birth_error")).toBeVisible();
      await expect(page.locator("#date_of_birth")).toBeFocused();
      await expect(page.locator("#legal_name")).toHaveValue(name);
      await expect(page.locator("#email")).toHaveCount(0);
      await expect(page.locator("#phone")).toHaveCount(0);
      await expect(page.locator("#referral_source")).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`first-visit-intake-gap-${vp.name}.png`), fullPage: true });
      await page.locator("#date_of_birth").fill("1990-01-01");
      for (let step = 1; step < INTAKE_STEPS.length; step++) {
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(0);
      }

      // Fix 3: Review & sign is its own step, and the client can go back and edit.
      await page.getByRole("button", { name: "Continue to review" }).click();
      await expect(page.getByRole("heading", { name: "Review & sign" })).toBeVisible();
      await expect(page.locator("#finish-intake")).toBeHidden();
      await page.getByRole("button", { name: "Edit intake answers" }).click();
      await expect(page.getByRole("heading", { name: "Review & sign" })).toHaveCount(0);
      await page.getByRole("button", { name: "Back", exact: true }).last().click();
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(0);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("button", { name: "Continue to review" }).click();
      await expect(page.getByRole("heading", { name: "Review & sign" })).toBeVisible();

      // P3: treatment consent is ticked and signed once here, after the answers; the policy is not asked again.
      await expect(page.locator("#finish-policy")).toHaveCount(0);
      await expect(page.locator("#finish-accuracy")).toHaveCount(0);
      await expect(page.locator("#finish-signature-hint")).toContainText("after your intake");
      await page.getByRole("button", { name: "Confirm appointment" }).click();
      await expect(page.locator(`#finish-agree-${consent.id}`)).toBeFocused();
      await expect(page.locator(`#finish-agree-${consent.id}-error`)).toBeVisible();
      await expect(page.locator("#finish-signature-error")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`first-visit-review-${vp.name}.png`), fullPage: true });

      // Fix 4: one place for communication choices, referral asked once.
      const preferences = page.getByTestId("communication-preferences");
      await expect(preferences.getByRole("checkbox", { name: /Text me appointment/ })).toBeVisible();
      await expect(page.locator("select[name=referral_source]")).toHaveCount(1);
      await preferences.getByRole("checkbox", { name: /Text me appointment/ }).check();
      await page.locator("select[name=referral_source]").selectOption("instagram");
      await page.locator(`#finish-agree-${consent.id}`).check();
      await page.locator("#finish-signature").fill(name);
      const mark = markResendLedger();
      await page.getByRole("button", { name: "Confirm appointment" }).click();
      await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`first-visit-booked-${vp.name}.png`), fullPage: true });

      // Fix 5: one signature, one record per form at its own version, signed after the intake answers were submitted.
      const signatures = await sql<{ template_id: string; template_version: number; signature_name: string; response: string; signed_at: string }>(
        `select template_id, template_version, signature_name, response, signed_at from public.client_consent_signatures where client_id = $1`, [clientId]);
      expect(signatures.map((row) => ({ ...row, signed_at: undefined }))).toEqual([{ template_id: consent.id, template_version: consent.version, signature_name: name, response: "accepted", signed_at: undefined }]);
      const intakes = await sql<{ status: string; responses: Record<string, unknown>; submitted_at: string }>(
        `select status, responses, submitted_at from public.client_intake_forms where client_id = $1 and deleted_at is null`, [clientId]);
      expect(intakes.map((row) => row.status), "the finished intake is the client's only one").toEqual(["submitted"]);
      const [intake] = intakes;
      expect(intake!.status).toBe("submitted");
      expect(intake!.responses.ack_accurate).toBe(true);
      expect(new Date(signatures[0]!.signed_at).getTime()).toBeGreaterThanOrEqual(new Date(intake!.submitted_at).getTime());
      expect(intake!.responses).toMatchObject({ legal_name: name, email, phone: "4165550142", referral_source: "Instagram", date_of_birth: "1990-01-01" });
      expect(await sql(
        `select a.status, a.referral_source, c.sms_consent_at is not null as sms, b.marketing_analytics_consent as marketing
           from public.appointments a join public.clients c on c.id = a.client_id
           left join public.booking_tracking_consents b on b.appointment_id = a.id
          where a.client_id = $1`, [clientId],
      )).toEqual([{ status: "confirmed", referral_source: "instagram", sms: true, marketing: false }]);

      expect((await page.context().cookies()).some((c) => c.name === COOKIE_NAME && c.value !== "")).toBe(false);
      // Fix 6: portal first, then Manage appointment; no new client record anywhere.
      const actions = page.getByTestId("booking-confirmed-visit").locator("xpath=..").locator("a, button");
      await expect(actions).toHaveText(["Go to client portal", "Manage appointment"]);
      await expect(page.getByRole("link", { name: "Manage appointment" })).toHaveAttribute("href", /\/manage\//);
      await page.getByRole("button", { name: "Go to client portal" }).click();
      await expect(page.getByRole("status")).toContainText(email);
      if (email === recovery && baseURL) {
        await expect.poll(() => readResendLedger(mark, { to: email }).flatMap((m) => m.hrefs ?? []).filter((h) => h.includes("/portal/verify/")).length).toBeGreaterThan(0);
        const link = readResendLedger(mark, { to: email }).flatMap((m) => m.hrefs ?? []).filter((h) => h.includes("/portal/verify/")).at(-1)!;
        await page.goto(link);
        await page.getByRole("button", { name: /continue to portal/i }).click();
        await expect(page.getByTestId("studio-portal")).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId("studio-portal")).toContainText(seed.serviceName);
        await page.screenshot({ path: testInfo.outputPath(`first-visit-portal-${vp.name}.png`), fullPage: true });
        const raw = (await page.context().cookies()).find((c) => c.name === COOKIE_NAME)?.value ?? "";
        expect(await sql(`select client_id from public.client_portal_sessions where session_token_hash = $1`,
          [createHash("sha256").update(raw).digest("hex")])).toEqual([{ client_id: clientId }]);
      }
      expect(await sql(`select count(*)::int n from public.clients where studio_id = $1 and archived_at is null and (normalized_email = $2 or pending_email = $2)`,
        [seed.studioId, email])).toEqual([{ n: 1 }]);
    });
  }

  test("with a card to save, the booking page signs the card authorization and policy once, and leaves treatment consent for later", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true, booking_card_policy = 'required',
                 cancellation_policy_text = 'Synthetic cancellation policy.' where id = $1`, [seed.studioId]);
    await seedE2eCardOnFileCapability(seed);
    await sql(`insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live)
               values ($1, 'Synthetic treatment consent', 'Synthetic text.', 'treatment_consent', 1, 'active', true)`, [seed.studioId]);
    await page.goto(`/book/${seed.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await expect(page.getByText("Card authorization", { exact: true })).toBeVisible();
    await expect(page.getByText("Synthetic treatment consent", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Booking policy", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Type your name to sign")).toHaveCount(1);
    await expect(page.locator("#first-visit-signature-hint")).toContainText("signed once, after your intake");
  });
});
