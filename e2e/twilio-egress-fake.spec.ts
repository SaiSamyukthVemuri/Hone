import { createHmac, randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { markTwilioEgress, readTwilioEgress, type TwilioEgressRecord } from "./helpers/twilio-egress";
import { TWILIO_FAKE_ACCEPT_LAST4, TWILIO_FAKE_AMBIGUOUS_503_LAST4 } from "./helpers/twilio-egress-config";
import { E2E_APP_ORIGIN, E2E_SMS_STUDIO_IDS, E2E_WEB_SERVER_ENV } from "./helpers/local-env";
import { randomNanpTestNumber } from "./helpers/nanp-test-number";
import { onKappaBuild } from "./helpers/kappa-build";

test.skip(onKappaBuild, "The test site simulates every text, so nothing reaches the stand-in for Twilio that this file reads.");
// A studio on the older account shows its clients the words they have always read; every other studio shows the new ones.
const OLDER_WORDS = /^text me appointment confirmations/i;
const NEW_WORDS = /^i agree to receive appointment confirmations/i;
async function bookWithSmsConsent(page: Page, s: E2eSeed, phone: string, words = OLDER_WORDS): Promise<void> {
  await page.goto(`/book/${s.slug}`);
  await expect(page.getByText(s.studioName).first()).toBeVisible();
  await page.getByRole("button", { name: /new client/i }).click();
  const slotButton = page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
  const nextDay = page.getByRole("button", { name: /^next available( day)?$/i });
  await expect(async () => {
    expect((await slotButton.count()) + (await nextDay.count())).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  if ((await slotButton.count()) === 0) {
    await nextDay.click();
    await expect(slotButton.first()).toBeVisible({ timeout: 20_000 });
  }
  await slotButton.first().click();
  await page.getByLabel(/your name/i).fill(s.clientName);
  await page.getByLabel(/^email/i).fill(s.clientEmail);
  await page.getByLabel(/phone/i).fill(phone);
  await page.getByRole("checkbox", { name: words }).check();
  await page.getByRole("button", { name: /book appointment/i }).click();
  await expect(page.getByRole("heading", { name: /your appointment is booked/i })).toBeVisible({
    timeout: 20_000,
  });
}
async function seedApprovedSender(studioId: string): Promise<void> {
  const live = await sql<{ n: number }>(
    `select count(*)::int as n from public.studio_sms_senders where studio_id = $1 and status = 'active'`,
    [studioId],
  );
  if (live[0]!.n > 0) return;
  const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
  const number = randomNanpTestNumber("604");
  const messagingServiceSid = `MG${hex(32)}`;
  const [{ id: practitionerId }] = await sql<{ id: string }>(
    `select id::text as id from public.practitioners where studio_id = $1 and role = 'owner' and active limit 1`,
    [studioId],
  );
  // A number from before 0650: that migration wrote its owner, and only the database may, so this row goes in past the guard.
  // Supabase allows this setting only as a SET command, so the values, all made here, are written into the text.
  await sql(
    `begin;
     set local session_replication_role = replica;
     insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at, account_owner, account_country)
     values ('${studioId}','twilio','active','CA','${number}','${number}','PN${hex(32)}','${messagingServiceSid}','hone-sms-${hex(32)}',now(),
       '${practitionerId}',1,now(),now(),'legacy','CA');
     commit;`,
  );
  const [{ id: senderId }] = await sql<{ id: string }>(`select id::text as id from public.studio_sms_senders where phone_number = $1`, [number]);
  await sql(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,'verified','evidence', now(), now())`,
    [studioId, senderId, number, messagingServiceSid, `QE${"9".repeat(32)}`],
  );
}
async function seedSmsStudio(studioId: string): Promise<E2eSeed> {
  const existing = await sql<{ slug: string; name: string; owner_email: string }>(
    `select slug, name, owner_email from public.studios where id = $1`,
    [studioId],
  );
  const seed =
    existing.length === 1
      ? ({
          studioId,
          slug: existing[0].slug,
          studioName: existing[0].name,
          ownerEmail: existing[0].owner_email,
          runId: "rerun",
          serviceName: "",
          clientName: `E2E SMS Client ${Math.random().toString(36).slice(2, 8)}`,
          clientEmail: `e2e-sms-${Math.random().toString(36).slice(2, 8)}@harness.local`,
        } as E2eSeed)
      : await seedE2eStudio(studioId, { booking: "legacy" });
  await sql(`update public.studios set send_confirmation_sms = true where id = $1`, [seed.studioId]);
  await verifyCountry(seed.studioId, "CA");
  await seedApprovedSender(seed.studioId);
  return seed;
}
async function verifyCountry(studioId: string, country: "CA" | "US"): Promise<void> {
  const jurisdiction = await sql<{ n: number }>(`select count(*)::int as n from public.studio_payment_jurisdictions where studio_id = $1`, [studioId]);
  if (jurisdiction[0]!.n > 0) return;
  await sql(`select * from public.set_studio_payment_jurisdiction($1, $2, $3, 'fixture:e2e', 'Synthetic verified onboarding pair', false, 'fixture:e2e-shared-number')`, [
    studioId,
    country,
    country === "CA" ? "cad" : "usd",
  ]);
}
async function seedSharedNumberStudio(studioId: string, country: "CA" | "US", textingOn = true): Promise<E2eSeed> {
  const existing = await sql<{ slug: string; name: string; owner_email: string }>(
    `select slug, name, owner_email from public.studios where id = $1`,
    [studioId],
  );
  const seed =
    existing.length === 1
      ? ({
          studioId,
          slug: existing[0].slug,
          studioName: existing[0].name,
          ownerEmail: existing[0].owner_email,
          runId: "rerun",
          serviceName: "",
          clientName: `E2E SMS Client ${Math.random().toString(36).slice(2, 8)}`,
          clientEmail: `e2e-sms-${Math.random().toString(36).slice(2, 8)}@harness.local`,
        } as E2eSeed)
      : await seedE2eStudio(studioId, { booking: "legacy" });
  await sql(`update public.studios set send_confirmation_sms = $2, send_24h_sms_reminders = $2, send_2h_sms_reminders = $2 where id = $1`, [seed.studioId, textingOn]);
  await verifyCountry(seed.studioId, country);
  return seed;
}
async function confirmationLedger(studioId: string): Promise<{ status: string; skip_reason: string | null } | null> {
  const rows = await sql<{ status: string; skip_reason: string | null }>(
    `select status, skip_reason from public.sms_outbound_messages
      where studio_id = $1 and purpose = 'appointment_confirmation'
      order by created_at desc limit 1`,
    [studioId],
  );
  return rows[0] ?? null;
}
async function confirmationCount(studioId: string): Promise<number> {
  const rows = await sql<{ n: number }>(
    `select count(*)::int as n from public.sms_outbound_messages where studio_id = $1 and purpose = 'appointment_confirmation'`,
    [studioId],
  );
  return rows[0]!.n;
}
async function ledgerStatus(studioId: string, purpose: string): Promise<string | null> {
  const rows = await sql<{ status: string }>(
    `select status from public.sms_outbound_messages where studio_id = $1 and purpose = $2 order by created_at desc limit 1`,
    [studioId, purpose],
  );
  return rows[0]?.status ?? null;
}
function inboundSms(request: APIRequestContext, body: string) {
  const url = `${E2E_APP_ORIGIN}/api/twilio/inbound-sms`;
  const form: Record<string, string> = {
    AccountSid: `AC${"0".repeat(32)}`,
    Body: body,
    From: `+1604555${TWILIO_FAKE_ACCEPT_LAST4}`,
    MessageSid: `SM${randomUUID().replace(/-/g, "")}`,
    To: E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER,
  };
  const payload = Object.keys(form).sort().reduce((acc, key) => acc + key + form[key], url);
  const signature = createHmac("sha1", E2E_WEB_SERVER_ENV.TWILIO_AUTH_TOKEN).update(payload).digest("base64");
  return request.post(url, { form, headers: { "x-twilio-signature": signature } });
}
function messagesTo(records: TwilioEgressRecord[], last4: string): TwilioEgressRecord[] {
  return records.filter((r) => r.kind === "message" && r.toLast4 === last4);
}
async function confirmationLedgerStatus(studioId: string): Promise<string | null> {
  const rows = await sql<{ status: string }>(
    `select status from public.sms_outbound_messages
      where studio_id = $1 and purpose = 'appointment_confirmation'
      order by created_at desc limit 1`,
    [studioId],
  );
  return rows[0]?.status ?? null;
}
test.describe("TWILIO-EGRESS-FAKE: the lane's server never reaches Twilio", () => {
  test("DEFAULT: the confirmation SMS is refused before connecting, and the app records a definite refusal", async ({
    page,
  }) => {
    const seed = await seedSmsStudio(E2E_SMS_STUDIO_IDS[0]);
    const mark = markTwilioEgress();
    await bookWithSmsConsent(page, seed, "+1 604 555 0199");
    await expect.poll(() => messagesTo(readTwilioEgress(mark), "0199").length, { timeout: 30_000 }).toBe(1);
    const [record] = messagesTo(readTwilioEgress(mark), "0199");
    expect(record).toMatchObject({
      via: "fetch",
      host: "api.twilio.com",
      path: "/2010-04-01/Accounts/{sid}/Messages.json",
      mode: "refuse",
    });
    expect(readTwilioEgress(mark).every((r) => r.mode === "refuse")).toBe(true);
    await expect.poll(() => confirmationLedgerStatus(seed.studioId), { timeout: 30_000 }).toBe("refused");
  });
  test(`...${TWILIO_FAKE_AMBIGUOUS_503_LAST4}: a 503 is read as ambiguous (unknown), never as a refusal`, async ({
    page,
  }) => {
    const seed = await seedSmsStudio(E2E_SMS_STUDIO_IDS[1]);
    const mark = markTwilioEgress();
    await bookWithSmsConsent(page, seed, `+1 604 555 ${TWILIO_FAKE_AMBIGUOUS_503_LAST4}`);
    await expect
      .poll(() => messagesTo(readTwilioEgress(mark), TWILIO_FAKE_AMBIGUOUS_503_LAST4).length, { timeout: 30_000 })
      .toBe(1);
    expect(messagesTo(readTwilioEgress(mark), TWILIO_FAKE_AMBIGUOUS_503_LAST4)[0]).toMatchObject({
      via: "fetch",
      host: "api.twilio.com",
      mode: "ambiguous_503",
    });
    await expect.poll(() => confirmationLedgerStatus(seed.studioId), { timeout: 30_000 }).toBe("unknown");
  });
});
test.describe.serial("HON-93 shared notification number: listed Canadian studios, Canadian phones only", () => {
  const SHARED_LAST4 = E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER.slice(-4);
  const PHONE = `+1604555${TWILIO_FAKE_ACCEPT_LAST4}`;
  const TOGGLES = ["Booking confirmations", "24-hour reminders", "2-hour reminders"];
  const toPhone = (since: ReturnType<typeof markTwilioEgress>) => messagesTo(readTwilioEgress(since), TWILIO_FAKE_ACCEPT_LAST4);
  test("Test Studio North: the owner turns texting on in Settings, and the booking confirmation reaches a Canadian client From the shared number", async ({
    page,
    browser,
  }) => {
    const seed = await seedSharedNumberStudio(E2E_SMS_STUDIO_IDS[2], "CA", false);
    await loginAsOwner(page, seed);
    await page.goto("/settings/integrations/text-messaging");
    for (const label of TOGGLES) {
      const toggle = page.getByRole("button", { name: label });
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(toggle).toBeEnabled();
    }
    const visitor = await browser.newContext();
    const client = await visitor.newPage();
    const mark = markTwilioEgress();
    await bookWithSmsConsent(client, seed, PHONE);
    await visitor.close();
    await expect.poll(() => toPhone(mark).length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => ledgerStatus(seed.studioId, "appointment_confirmation"), { timeout: 30_000 }).toBe("accepted");

    const saved = await sql<{ c: boolean; r24: boolean; r2: boolean }>(
      `select send_confirmation_sms as c, send_24h_sms_reminders as r24, send_2h_sms_reminders as r2 from public.studios where id = $1`,
      [seed.studioId],
    );
    expect(saved[0]).toEqual({ c: true, r24: true, r2: true });

    const sent = toPhone(mark);
    expect(sent).toHaveLength(1);
    for (const message of sent) {
      // From the shared number (the lane's TWILIO_FROM_NUMBER), with no Messaging Service of the studio's own.
      expect(message).toMatchObject({ mode: "accept", fromLast4: SHARED_LAST4, viaService: false });
    }
  });
  test("an unlisted Canadian studio gets no text: skipped before any claim, no provider call", async ({ page }) => {
    const seed = await seedSharedNumberStudio(randomUUID(), "CA");
    const mark = markTwilioEgress();
    await bookWithSmsConsent(page, seed, PHONE, NEW_WORDS);
    expect(await confirmationLedger(seed.studioId)).toBeNull();
    expect(toPhone(mark)).toEqual([]);
  });
  test("HELP to the shared number names Hone, never a studio (STOP and START across studios are proved on the database: tests/db/sms-shared-number-reminders)", async ({ request }) => {
    const help = await inboundSms(request, "HELP");
    expect(help.status()).toBe(200);
    expect(await help.text()).toContain("Hone appointment and waitlist texts: sent by Hone on behalf of your studio.");
  });
  test("the same studio never sends to a US phone from the shared number: skipped before any claim, no provider call", async ({ page }) => {
    const seed = await seedSharedNumberStudio(E2E_SMS_STUDIO_IDS[2], "CA");
    const consents = async () =>
      (await sql<{ n: number }>(`select count(*)::int as n from public.sms_consent_events where studio_id = $1`, [seed.studioId]))[0]!.n;
    const before = await confirmationCount(seed.studioId);
    const consentsBefore = await consents();
    const mark = markTwilioEgress();
    await bookWithSmsConsent(page, seed, "+1 206 555 0178");
    // The booking awaits its confirmation text before it answers, so the send path has run: consent is recorded, and no text was claimed.
    expect(await consents()).toBeGreaterThan(consentsBefore);
    expect(await confirmationCount(seed.studioId)).toBe(before);
    expect(messagesTo(readTwilioEgress(mark), "0178")).toEqual([]);
  });
  test("a listed US studio is refused the shared number: skipped as no_approved_sender, no provider call", async ({ page }) => {
    const seed = await seedSharedNumberStudio(E2E_SMS_STUDIO_IDS[3], "US");
    const mark = markTwilioEgress();
    await bookWithSmsConsent(page, seed, "+1 604 555 0179");
    // The booking awaits its confirmation text before it answers, so by now the send path has run and refused before any claim.
    const consented = await sql<{ n: number }>(`select count(*)::int as n from public.sms_consent_events where studio_id = $1`, [seed.studioId]);
    expect(consented[0]!.n).toBeGreaterThan(0);
    expect(await confirmationLedger(seed.studioId)).toBeNull();
    expect(messagesTo(readTwilioEgress(mark), "0179")).toEqual([]);
  });
});
