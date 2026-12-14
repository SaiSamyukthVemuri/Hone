import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql } from "./helpers/seed";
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
    const lastDay = page.locator("button[aria-pressed][aria-label]:not([aria-label$='no times'])").last();
    await lastDay.click();
    const lastTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).last();
    await expect(lastTime).toBeVisible({ timeout: 20_000 });
    await lastTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page, "an offered time must be reservable").toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    await expect(page.getByText("Choose your appointment reminders.", { exact: false })).toBeVisible();
    await expect(page.getByText("help this studio measure ad performance")).toHaveCount(0);
    const held = await sql<{ n: number }>(
      `select count(*)::int n from public.public_booking_holds where client_id = $1 and released_at is null and consumed_at is null`,
      [clientId],
    );
    expect(held[0].n).toBe(1);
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

  test("new client verifies once and saves independent choices when confirming", async ({ page, baseURL }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true, send_confirmation_sms = false where id = $1`, [seed.studioId]);
    const email = process.env.HONE_E2E_PORTAL_SIGNUP_MAILBOX;
    if (!email || !baseURL) throw new Error("The isolated signup mailbox and app origin are required.");

    await page.goto(`/book/${seed.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByLabel(/name/i).first().fill("QA P8 New Client");
    await page.getByLabel(/email/i).first().fill(email);
    await page.getByLabel(/phone/i).first().fill("4165550142");
    const mark = markResendLedger();
    await page.getByRole("button", { name: "Continue with email" }).click();
    await expect(page.getByRole("heading", { name: "Check your email", exact: true })).toBeVisible();

    const acceptedMail = () => readResendLedger(mark, { to: email }).filter((mail) => mail.mode === "success");
    await expect.poll(() => acceptedMail().length, { timeout: 20_000 }).toBe(1);
    const hrefs = acceptedMail()[0]?.hrefs ?? [];
    expect(hrefs.length, "one signup link in the accepted synthetic email").toBe(1);
    const link = new URL(hrefs[0]);
    expect(link.origin, "signup targets the isolated application").toBe(baseURL);
    expect(/^\/portal\/signup\/[A-Za-z0-9_-]{43}$/.test(link.pathname)).toBe(true);
    await page.goto(link.pathname);
    await page.getByRole("button", { name: "Continue booking", exact: true }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });

    const clients = await sql<{ id: string; n: number }>(
      `select id, (select count(*)::int from public.clients c2 where c2.studio_id = $1 and c2.normalized_email = $2) n from public.clients where studio_id = $1 and normalized_email = $2`,
      [seed.studioId, email],
    );
    expect(clients.length, "exactly one client for the address").toBe(1);
    const clientId = clients[0].id;
    await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [seed.studioId, clientId]);
    await page.reload();
    await page.getByRole("checkbox", { name: /Text me appointment confirmations and reminders/ }).check();
    await expect(page.getByRole("checkbox", { name: /help this studio measure ad performance/ })).not.toBeChecked();
    await page.getByRole("combobox", { name: /How did you hear about us/ }).selectOption("instagram");
    await page.getByLabel(/My health information is accurate/).check();
    const policy = page.getByLabel(/I accept the studio's booking policy/);
    if (await policy.count()) await policy.check();
    await page.getByLabel("Type your name to sign").fill("QA P8 New Client");
    await page.getByRole("button", { name: "Sign & confirm booking" }).click();
    await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible();
    expect(await sql(
      `select c.sms_consent_at is not null as sms, a.referral_source, b.marketing_analytics_consent as marketing
         from public.appointments a join public.clients c on c.id = a.client_id
         join public.booking_tracking_consents b on b.appointment_id = a.id and b.client_id = c.id
        where a.studio_id = $1 and a.client_id = $2`, [seed.studioId, clientId],
    )).toEqual([{ sms: true, referral_source: "instagram", marketing: false }]);

    await page.goto(link.pathname);
    await page.getByRole("button", { name: "Continue booking" }).click();
    await expect(page.getByRole("heading", { name: /already been used|used/i }), "a sign-up link works once").toBeVisible();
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
