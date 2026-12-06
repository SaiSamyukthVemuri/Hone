import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { markTwilioEgress, readTwilioEgress, type TwilioEgressRecord } from "./helpers/twilio-egress";
import { TWILIO_FAKE_AMBIGUOUS_503_LAST4 } from "./helpers/twilio-egress-config";
import { E2E_SMS_STUDIO_IDS } from "./helpers/local-env";
import { randomNanpTestNumber } from "./helpers/nanp-test-number";

// TWILIO-EGRESS-FAKE (MSG-006). The browser half of the fence: the REAL lane
// server, reached through a REAL public booking whose client ticks the SMS
// consent box, sends its confirmation SMS through lib/sms/twilio.ts - and the
// preload (e2e/helpers/twilio-egress-fake.cjs, loaded through
// E2E_WEB_SERVER_ENV.NODE_OPTIONS) answers it in-process. The request never
// leaves the server: the fake records it, and the app's own delivery ledger
// shows it read the fake's answer. Unit proof on every request stack, with a
// socket backstop: tests/scripts/twilio-egress-fake.test.ts.
//
// Synthetic studio, client and numbers only (+1 604 555 01xx, a fictional range).

async function bookWithSmsConsent(page: Page, s: E2eSeed, phone: string): Promise<void> {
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
  await page.getByRole("checkbox", { name: /text me appointment confirmations/i }).check();
  await page.getByRole("button", { name: /book appointment/i }).click();
  await expect(page.getByRole("heading", { name: /your appointment is booked/i })).toBeVisible({
    timeout: 20_000,
  });
}

// HON-93: a studio texts only from its own APPROVED sender (active, with a verified campaign binding for the same number and Messaging
// Service); with none it sends nothing and there is no fallback to Hone's number. A synthetic one, so the confirmation SMS is attempted
// and reaches the egress fake.
async function seedApprovedSender(studioId: string): Promise<void> {
  // A re-run against the same stack reuses the fixed studio, which already has its one live sender.
  const live = await sql<{ n: number }>(
    `select count(*)::int as n from public.studio_sms_senders where studio_id = $1 and status = 'active'`,
    [studioId],
  );
  if (live[0]!.n > 0) return;
  const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
  // 0229 binds only a NANP number whose exchange starts 2-9; the old 1_000_000..9_999_999 draw failed one run in nine.
  const number = randomNanpTestNumber("604");
  const messagingServiceSid = `MG${hex(32)}`;
  const [{ id: practitionerId }] = await sql<{ id: string }>(
    `select id::text as id from public.practitioners where studio_id = $1 and role = 'owner' and active limit 1`,
    [studioId],
  );
  const [{ id: senderId }] = await sql<{ id: string }>(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio','active','CA',$2,$2,$3,$4,$5,now(),$6,1, now(), now())
     returning id::text as id`,
    [studioId, number, `PN${hex(32)}`, messagingServiceSid, `hone-sms-${hex(32)}`, practitionerId],
  );
  await sql(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,'verified','evidence', now(), now())`,
    [studioId, senderId, number, messagingServiceSid, `QE${"9".repeat(32)}`],
  );
}

// HON-93: SMS is sent only for studios named in HONE_SMS_STUDIO_ALLOWLIST (fail closed), so each test uses one of the FIXED synthetic
// studio ids the lane server allows (E2E_SMS_STUDIO_IDS), reused on a re-run against the same stack.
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
      : await seedE2eStudio(studioId);
  await sql(`update public.studios set send_confirmation_sms = true where id = $1`, [seed.studioId]);
  await seedApprovedSender(seed.studioId);
  return seed;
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

    // The send happened, and the fake - not Twilio - answered it.
    await expect.poll(() => messagesTo(readTwilioEgress(mark), "0199").length, { timeout: 30_000 }).toBe(1);
    const [record] = messagesTo(readTwilioEgress(mark), "0199");
    expect(record).toMatchObject({
      via: "fetch",
      host: "api.twilio.com",
      path: "/2010-04-01/Accounts/{sid}/Messages.json",
      mode: "refuse",
    });
    // Nothing else bound for Twilio went any other way during this booking.
    expect(readTwilioEgress(mark).every((r) => r.mode === "refuse")).toBe(true);

    // lib/sms/twilio.ts read the refusal as a definite non-send.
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
