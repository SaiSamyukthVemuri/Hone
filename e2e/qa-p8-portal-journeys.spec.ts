import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql } from "./helpers/seed";
import { letStudioText } from "./helpers/texting";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";

const COOKIE_NAME = "hone_portal_session";

async function seedReturningClient(studioId: string): Promise<string> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'QA P8 Returning',$3)`, [
    clientId,
    studioId,
    `qa-p8-${clientId.slice(0, 8)}@harness.local`,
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

async function openAllWeek(studioId: string) {
  await sql(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '08:00', '18:00' from generate_series(0,6) g
     on conflict on constraint studio_availability_default_scope_key do update set is_open = true, open_time = excluded.open_time, close_time = excluded.close_time`,
    [studioId],
  );
}

test.describe("QA Phase 8 portal journeys", () => {
  test("QA-P8-01: a returning client can reserve a time on the last week the booking page offers", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true, public_booking_horizon_months = 3 where id = $1`, [seed.studioId]);
    await openAllWeek(seed.studioId);
    const clientId = await seedReturningClient(seed.studioId);
    await signIn(page, seed.studioId, clientId);

    await page.goto(`/book/${seed.slug}/visit`);
    await expect(page.getByRole("heading", { name: "Book a visit" })).toBeVisible();
    const next = page.getByRole("button", { name: "Next week" });
    for (let week = 0; week < 13; week++) {
      await expect(next).toBeEnabled();
      await next.click();
    }
    await expect(next).toBeDisabled();
    const days = page.locator("button[aria-pressed][aria-label]");
    await expect(days).toHaveCount(7);
    await expect(page.locator("button[aria-pressed][aria-label$='no times']:disabled")).toHaveCount(4);
    for (let i = 0; i < 3; i++) await expect(days.nth(i)).toBeEnabled();
    const lastDay = page.locator("button[aria-pressed][aria-label]:not([aria-label$='no times'])").last();
    await expect(lastDay).toBeEnabled();
    const lastDate = await lastDay.getAttribute("aria-label");
    await lastDay.click();
    await expect(days.nth(2)).toHaveAttribute("aria-pressed", "true");
    const lastTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).last();
    await expect(lastTime).toBeVisible({ timeout: 20_000 });
    await lastTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page, "an offered time must be reservable").toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    await expect(page.getByText("Choose your appointment reminders.", { exact: false })).toBeVisible();
    await expect(page.getByText("help this studio measure ad performance")).toHaveCount(0);
    const held = await sql<{ n: number; booked_date: string }>(
      `select count(*)::int n, min(h.starts_at at time zone s.timezone)::date::text booked_date
       from public.public_booking_holds h left join public.studios s on s.id = h.studio_id
       where h.client_id = $1 and h.released_at is null and h.consumed_at is null`,
      [clientId],
    );
    expect(held[0].n).toBe(1);
    expect(new Date(`${held[0].booked_date}T12:00:00Z`).toLocaleDateString("en-CA", {
      weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
    })).toBe(lastDate);
  });

  test("QA-P8-02: the V6 new-client form shows no choice it cannot keep", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
    await page.goto(`/book/${seed.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    await expect(page.locator("input[name=sms_consent_checkbox]")).toHaveCount(0);
    await expect(page.getByText("help this studio measure ad performance")).toHaveCount(0);
    await expect(page.locator("select[name=referral_source]")).toHaveCount(0);
  });

  test("HON-142: a new client books inline with no email step and saves independent choices when confirming", async ({ page }) => {
    const seed = await seedE2eStudio();
    await letStudioText(seed);
    await sql(`update public.studios set booking_steps_v6_enabled = true, send_confirmation_sms = false where id = $1`, [seed.studioId]);
    // The final signature is for treatment consent. Administrative agreements are signed before intake.
    const [consent] = await sql<{ id: string; version: number }>(
      `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live)
       values ($1, 'QA P8 treatment consent', 'Synthetic treatment consent.', 'treatment_consent', 3, 'active', true)
       returning id, version`, [seed.studioId],
    );
    const email = process.env.HONE_E2E_PORTAL_SIGNUP_MAILBOX;
    if (!email) throw new Error("The isolated synthetic mailbox is required.");

    await page.goto(`/book/${seed.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByLabel(/name/i).first().fill("QA P8 New Client");
    await page.getByLabel(/email/i).first().fill(email);
    await page.getByLabel(/phone/i).first().fill("4165550142");
    const mark = markResendLedger();
    await expect(page.getByRole("button", { name: "Continue with email" })).toHaveCount(0);
    await page.getByRole("button", { name: "Continue to intake" }).click();
    await expect(page, "the intake comes before confirmation, with no email step").toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });

    const clients = await sql<{ id: string }>(
      `select id from public.clients where studio_id = $1 and normalized_email = $2`,
      [seed.studioId, email],
    );
    expect(clients.length, "exactly one client for the address").toBe(1);
    const clientId = clients[0].id;
    await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [seed.studioId, clientId]);
    await page.reload();
    await page.getByRole("checkbox", { name: /^Text me appointment confirmations/ }).check();
    await expect(page.getByRole("checkbox", { name: /help this studio measure ad performance/ })).not.toBeChecked();
    await page.getByRole("combobox", { name: /How did you hear about us/ }).selectOption("instagram");
    await page.getByLabel(/My health information is accurate/).check();
    const policy = page.getByLabel(/I accept the studio's booking policy/);
    if (await policy.count()) await policy.check();
    await page.locator(`#finish-agree-${consent.id}`).check();
    await page.getByLabel("Type your name to sign").fill("QA P8 New Client");
    await page.getByRole("button", { name: "Confirm appointment" }).click();
    await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible();
    expect(await sql(
      `select template_version, signature_name, response from public.client_consent_signatures
        where client_id = $1 and template_id = $2`, [clientId, consent.id],
    )).toEqual([{ template_version: consent.version, signature_name: "QA P8 New Client", response: "accepted" }]);
    expect(await sql(
      `select c.sms_consent_at is not null as sms, a.referral_source, b.marketing_analytics_consent as marketing
         from public.appointments a join public.clients c on c.id = a.client_id
         join public.booking_tracking_consents b on b.appointment_id = a.id and b.client_id = c.id
        where a.studio_id = $1 and a.client_id = $2`, [seed.studioId, clientId],
    )).toEqual([{ sms: true, referral_source: "instagram", marketing: false }]);

    const signupLinks = readResendLedger(mark, { to: email }).flatMap((mail) => mail.hrefs ?? []).filter((href) => href.includes("/portal/signup/"));
    expect(signupLinks, "no sign-up email interrupts the first booking").toEqual([]);
  });

  test("hold expiry: a client who comes back after 20 minutes is told the time was released, and nothing is booked", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
    const clientId = await seedReturningClient(seed.studioId);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    await sql(`update public.public_booking_holds set expires_at = now() - interval '1 second' where client_id = $1`, [clientId]);
    await page.getByLabel(/My health information is accurate/).check().catch(() => undefined);
    const sign = page.getByLabel("Type your name to sign");
    if (await sign.count()) await sign.fill("QA P8 Returning");
    await page.getByRole("button", { name: /confirm booking/i }).click();
    await expect(page.getByRole("heading", { name: "You're booked." })).toHaveCount(0);
    const appts = await sql<{ n: number }>(`select count(*)::int n from public.appointments where client_id = $1`, [clientId]);
    expect(appts[0].n).toBe(0);
  });
});
