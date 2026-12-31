import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { sql, type E2eSeed } from "./helpers/seed";
import { TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";
import { localOnly, newPilot, optionalConsent, pilotSender, promisedWords } from "./helpers/us-sms-pilot";

const view = { viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: "block" as const };
test.use({ ...view, trace: "off", screenshot: "off", video: "off" });

type Choice = "declined" | "agreed" | "outdated";

// Use distinct fictional US phone numbers. The local adapter accepts only 0150.
const phones = { declined: "+12125550151", agreed: "+13125550150", outdated: "+16175550152" } as const;

async function book(client: Page, owner: Page, seed: E2eSeed, choice: Choice) {
  const email = `success+booking-${randomUUID()}@harness.local`;
  const phone = phones[choice];
  await client.goto(`/book/${seed.slug}`);
  await client.getByRole("button", { name: /new client/i }).click();
  const slotButton = client.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
  const nextDay = client.getByRole("button", { name: /^next available( day)?$/i });
  await expect(async () => {
    expect((await slotButton.count()) + (await nextDay.count())).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  if ((await slotButton.count()) === 0) {
    await nextDay.click();
    await expect(slotButton.first()).toBeVisible({ timeout: 20_000 });
  }
  await slotButton.first().click();
  await client.getByLabel(/your name/i).fill("Sample " + choice);
  await client.getByLabel(/^email/i).fill(email);
  await client.getByLabel(/phone/i).fill(phone);
  const agree = await optionalConsent(client, true);
  if (choice === "agreed") {
    const field = client.getByLabel(/phone/i);
    await agree.check();
    await expect(agree).toBeChecked();
    await field.fill("+14155550158");
    await expect(agree).not.toBeChecked();
    await field.fill(phone);
    await expect(agree).not.toBeChecked();
  }
  if (choice !== "declined") {
    await agree.check();
    await expect(agree).toBeChecked();
  }
  if (choice === "outdated") {
    await owner.goto(TEXTING_SETUP);
    const day = owner.getByTestId("texting-settings").getByRole("button", { name: "24-hour reminders", exact: true });
    await expect(day).toHaveAttribute("aria-pressed", "true");
    await day.click();
    await expect(day).toHaveAttribute("aria-pressed", "false");
    await expect(agree).toBeChecked();
  }
  await client.getByRole("button", { name: "Book appointment", exact: true }).click();
  await expect(client.getByRole("heading", { name: /your appointment is booked/i })).toBeVisible({ timeout: 20_000 });
  if (choice === "outdated") await expect(client.getByTestId("sms-consent-not-saved")).toBeVisible();
  else await expect(client.getByTestId("sms-consent-not-saved")).toHaveCount(0);
  return { email, phone };
}

async function evidence(seed: E2eSeed, email: string, phone: string, optedIn: boolean) {
  const values = [seed.studioId, email, phone, promisedWords(true).join("\n")];
  const visit = await sql(`select c.sms_consent_at is not null as consented
    from public.clients c join public.appointments a on a.client_id=c.id and a.studio_id=c.studio_id
    where c.studio_id=$1 and lower(c.email)=lower($2)`, values.slice(0, 2));
  expect(visit).toEqual([{ consented: optedIn }]);
  const receipts = await sql(`select e.purpose, e.source, e.wording_version, e.wording_text=$4 as exact_words,
      e.phone_e164=$3 as scoped, b.event_id is not null as bound
    from public.sms_consent_events e
    join public.clients c on e.client_id=c.id and e.studio_id=c.studio_id
    left join public.sms_client_consent_bindings b on b.event_id=e.id and b.client_id=e.client_id
    where c.studio_id=$1 and lower(c.email)=lower($2) order by e.purpose::text`,values);
  expect(receipts).toEqual(optedIn ? ["appointment_confirmations","appointment_reminders"].map(purpose => ({
    purpose, source: "public_booking", wording_version: "appointment_sms_pilot_v1_7",
    exact_words: true, scoped: true, bound: true,
  })) : []);
}

test("A sponsored studio books a new client with or without texts and refuses a superseded opt-in",
  { tag: "@exclusive" }, async ({ baseURL, browser, context, page }, info) => {
    test.setTimeout(240_000);
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || info.config.workers !== 1 || info.project.retries !== 0 || baseURL !== E2E_APP_ORIGIN ||
        env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_SUPABASE_URL !== E2E_SUPABASE_URL ||
        ![E2E_APP_ORIGIN,E2E_DB_URL,E2E_MAILPIT_URL,E2E_SUPABASE_URL].every(isLoopbackUrl) ||
        env.VERCEL_ENV || env.HONE_SMS_PROVISIONING_FAKE !== "allow" || env.TWILIO_HONE_REGISTRATION_ENABLED === "true" ||
        env.TWILIO_HONE_SENDING_ENABLED !== "true" || env.TWILIO_HONE_ACCOUNT_SID !== E2E_WEB_SERVER_ENV.TWILIO_HONE_ACCOUNT_SID ||
        env.TWILIO_HONE_AUTH_TOKEN !== E2E_WEB_SERVER_ENV.TWILIO_HONE_AUTH_TOKEN ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.SMS_PHONE_HASH_KEYS !== E2E_WEB_SERVER_ENV.SMS_PHONE_HASH_KEYS ||
        env.SMS_PHONE_HASH_ACTIVE_KEY !== E2E_WEB_SERVER_ENV.SMS_PHONE_HASH_ACTIVE_KEY) {
      throw new Error("Personal consent requires the isolated sponsored stack with synthetic transports and hashes.");
    }
    const mark = markTwilioEgress();
    const mail = markResendLedger();
    await localOnly(context);
    const { seed, scope, closeGates } = await newPilot(page, true);
    expect(new Set(Object.values(phones).map(n => n.slice(-4))).size).toBe(3);
    let allowedEmail = "";
    try {
      for (const choice of ["declined", "agreed", "outdated"] as const) {
        const visitor = await browser.newContext({ baseURL, ...view });
        try {
          await localOnly(visitor);
          const { email, phone } = await book(await visitor.newPage(), page, seed, choice);
          const optedIn = choice === "agreed";
          if (optedIn) allowedEmail = email;
          const expected = choice === "declined" ? 0 : 1;
          await expect.poll(() => readResendLedger(mail, { to: email }).length).toBeGreaterThanOrEqual(1);
          expect(readResendLedger(mail, { to: email }).every(r => r.mode === "success")).toBe(true);
          await evidence(seed,email,phone,optedIn);
          const sends = () => readTwilioEgress(mark).filter(row => row.kind !== "stop_read" && row.kind !== "pilot_read");
          await expect.poll(() => sends().length).toBe(expected);
          expect(sends().every(r => r.kind === "message" && r.mode === "accept" &&
          r.pilotRoute === true && r.viaService === true &&
            r.toLast4 === "0150" && r.fromLast4 === pilotSender.slice(-4) && (r.bodyBytes ?? 0) > 0)).toBe(true);
          expect(await sql(`select m.studio_id=$1 and a.studio_id=$1 and c.studio_id=$1 and lower(c.email)=lower($2) as scoped,
              m.status, m.purpose
            from public.sms_outbound_messages m left join public.appointments a on a.id=m.appointment_id
            left join public.clients c on c.id=a.client_id
            where m.provider_message_sid is not null or m.status='accepted'`,[seed.studioId,allowedEmail]))
            .toEqual(expected ? [{ scoped: true, status: "accepted", purpose: "appointment_confirmation" }] : []);
          expect(await sql(`select studio_id=$1 as scoped, purpose, parts>0 and parts<=4 as bounded
            from public.us_sms_pilot_events where action='reserve'`,[seed.studioId]))
            .toEqual(expected ? [{ scoped: true, purpose: "appointment_confirmation", bounded: true }] : []);
        } finally {
          await visitor.close();
        }
      }
      expect(await scope()).toEqual({ confirmations: true, reminder_24h: false, reminder_2h: true });
      expect(await sql(`select (select count(*)=3 from public.appointments where studio_id=$1)
        and (select count(*)=2 from public.sms_consent_events)
        and not exists(select 1 from public.hone_studio_agreements where studio_id=$1)
        and not exists(select 1 from public.studio_shared_texting_days) as exact`, [seed.studioId]))
        .toEqual([{ exact: true }]);
    } finally {
      await closeGates();
    }
    const records = readTwilioEgress(mark);
    expect(records.some(row => row.kind === "pilot_read" && row.mode === "accept")).toBe(true);
    expect(records.some(row => row.kind === "refused")).toBe(false);
    expect(records.filter(row => row.kind !== "stop_read" && row.kind !== "pilot_read")).toHaveLength(1);
  });
