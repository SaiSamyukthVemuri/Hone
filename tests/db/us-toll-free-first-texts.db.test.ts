import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
// The account of a number, its key and its limits come from the real database too.
vi.unmock("@/lib/sms/sender-account-read");
vi.unmock("@/lib/sms/subaccount-key");
vi.unmock("@/lib/sms/texting-limits");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { POST as inboundSms } from "@/app/api/twilio/inbound-sms/route";
import { POST as messageStatus } from "@/app/api/twilio/message-status/route";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { syncStudioCampaignBinding } from "@/lib/sms/campaign-binding-sync";
import { campaignStatusReaderFor } from "@/lib/sms/provider";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { forgetAllSubaccountKeys } from "@/lib/sms/subaccount-key";
import type { TwilioAccount } from "@/lib/sms/twilio-account";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { canadaAsItIs, givePlan, letItText } from "./helpers/shared-texting";

/**
 * A US studio's own toll-free number from the request to the first texts: the real approval check, the real sending, the real addresses Twilio
 * calls and the real database. EVERY ANSWER OF TWILIO HERE IS MADE UP, the approval too: no carrier has seen anything.
 * us-toll-free-signup.spec.ts walks what the owner sees up to the approval.
 */

const ORIGIN = "http://localhost:3000";
const SHARED_FROM = "+16045550164";
const OLDER = { sid: `AC${"1".repeat(32)}`, key: "a".repeat(32) };
const PARENT = { sid: `AC${"2".repeat(32)}`, key: "b".repeat(32) };
const OWN = { sid: `AC${randomBytes(16).toString("hex")}`, key: "c".repeat(32) };
const OWN_ACCOUNT: TwilioAccount = { owner: "hone", accountSid: OWN.sid };
const NUMBER = `+1844555${String(randomInt(10_000)).padStart(4, "0")}`;
const NUMBER_SID = `PN${randomBytes(16).toString("hex")}`;
const SERVICE_SID = `MG${randomBytes(16).toString("hex")}`;
const WORDING = "Text me appointment confirmations and reminders.\nMsg & data rates may apply.";

type Review = { status: "PENDING_REVIEW" | "TWILIO_REJECTED" | "TWILIO_APPROVED"; code?: number };
type Sent = { account: string; authorization: string; form: URLSearchParams };

let US: SeededStudio;
let CA: SeededStudio;
let review: Review;
let sent: Sent[];
let putCanadaBack: () => Promise<void>;
let keywordsBefore = 0;
const realFetch = globalThis.fetch;
const newSid = () => `SM${randomUUID().replace(/-/g, "")}`;
const basic = (account: { sid: string; key: string }) => `Basic ${Buffer.from(`${account.sid}:${account.key}`).toString("base64")}`;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

/** Twilio as this walk needs it. An account answers only to its own key, and an address nobody named is an error. */
function twilio(url: URL, init: RequestInit | undefined): Promise<Response> {
  const authorization = new Headers(init?.headers).get("authorization") ?? "";
  if (url.hostname === "messaging.twilio.com" && url.pathname === "/v1/Tollfree/Verifications") {
    expect(authorization).toBe(basic(OWN));
    return json({ verifications: [{ sid: "HH" + "7".repeat(32), status: review.status, edit_allowed: review.status === "TWILIO_REJECTED", rejection_reasons: review.code ? [{ code: review.code }] : [] }] });
  }
  const [, account, rest] = /^\/2010-04-01\/Accounts\/(AC[0-9a-f]{32})(.*)$/.exec(url.pathname) ?? [];
  if (account === OWN.sid && rest === ".json") {
    expect(authorization, "only the parent account reads a studio's key").toBe(basic(PARENT));
    return json({ sid: OWN.sid, owner_account_sid: PARENT.sid, auth_token: OWN.key });
  }
  if (account === OWN.sid && rest === "/IncomingPhoneNumbers.json") return json({ incoming_phone_numbers: [{ sid: NUMBER_SID, phone_number: NUMBER }] });
  if (account && rest === "/Messages.json") {
    if (init?.method !== "POST") return json({ messages: [], next_page_uri: null });
    sent.push({ account, authorization, form: new URLSearchParams(String(init.body)) });
    return json({ sid: newSid(), status: "queued" }, 201);
  }
  return Promise.reject(new Error(`Twilio has no answer here for ${url.hostname}${url.pathname}`));
}

beforeAll(async () => {
  putCanadaBack = await canadaAsItIs();
  keywordsBefore = Number((await adminQuery("select coalesce(max(seq), 0) as seq from public.sms_keyword_events")).rows[0]!.seq);
  CA = await seedStudio("walk-us-neighbour");
  await letItText(CA);
  US = await seedStudio("walk-us", { verifiedPaymentJurisdiction: false });
  await adminQuery("select * from public.set_studio_payment_jurisdiction($1,'US','usd','fixture:db-harness','Synthetic verified onboarding pair',false,'fixture:walk-us')", [US.studioId]);
  await givePlan(US);
  await adminQuery("update public.studios set name = 'Maple Walk Studio', buffer_minutes = 0, send_confirmation_sms = true where id = any($1::uuid[])", [[US.studioId, CA.studioId]]);
  await adminQuery("insert into public.studio_twilio_accounts (studio_id, account_sid, state) values ($1, $2, 'active')", [US.studioId, OWN.sid]);
  const claim = `hone-sms-${randomBytes(16).toString("hex")}`;
  await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation)
     values ($1, 'twilio', 'provisioning', 'US', $2, $3, now(), $4, 1)`,
    [US.studioId, NUMBER, claim, US.practitionerId],
  );
  const parked = await adminQuery("select public.park_studio_sms_toll_free_for_verification($1, $2, 1, $3, $4, $5) as r", [US.studioId, claim, NUMBER, NUMBER_SID, SERVICE_SID]);
  expect(parked.rows).toEqual([{ r: "awaiting_verification" }]);
});
afterAll(async () => {
  await putCanadaBack();
  // A STOP here is stored as a hash, and after one the database refuses every reader without hashes, which other test files are.
  await adminQuery(`begin; set local session_replication_role = replica; delete from public.sms_keyword_events where seq > ${keywordsBefore}; commit`);
  await adminQuery("delete from public.studio_sms_senders where studio_id = $1", [US.studioId]).catch(() => {});
  await closePool();
});
beforeEach(() => {
  for (const name of ["VERCEL", "VERCEL_ENV", "TWILIO_MESSAGING_SERVICE_SID", "HONE_SMS_STUDIO_ALLOWLIST", "HONE_SMS_SHARED_SENDER_COUNTRIES", "OPS_ALERT_EMAILS", "RESEND_API_KEY"]) vi.stubEnv(name, "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", OLDER.sid);
  vi.stubEnv("TWILIO_AUTH_TOKEN", OLDER.key);
  vi.stubEnv("TWILIO_FROM_NUMBER", SHARED_FROM);
  vi.stubEnv("TWILIO_HONE_ACCOUNT_SID", PARENT.sid);
  vi.stubEnv("TWILIO_HONE_AUTH_TOKEN", PARENT.key);
  vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", "true");
  vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "texting-verifications@hone.test");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", ORIGIN);
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", ORIGIN);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
  forgetAllSubaccountKeys();
  sent = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.endsWith(".twilio.com")) return twilio(url, init);
    return url.origin === new URL(E2E_SUPABASE_URL).origin ? realFetch(input, init) : Promise.reject(new Error(`no other address in this test: ${url.hostname}`));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The daily check for this one studio, after Twilio's made-up answer. */
const checkAfter = (answer: Review) => {
  review = answer;
  return syncStudioCampaignBinding({ admin: createAdminClient(), provider: campaignStatusReaderFor(OWN_ACCOUNT)!, account: OWN_ACCOUNT, studioId: US.studioId });
};

let visits = 0;
let waited: Awaited<ReturnType<typeof booked>>;
async function booked(s: SeededStudio, phone = randomNanpTestNumber("212")) {
  const starts = new Date(Date.now() + 5 * 86_400_000 + (visits += 1) * 5 * 60_000);
  const [clientId, visitId] = [randomUUID(), randomUUID()];
  await adminQuery("insert into public.clients (id, studio_id, name, phone, sms_consent_at) values ($1, $2, 'Walk client', $3, now())", [clientId, s.studioId, phone]);
  await adminQuery(
    "select public.record_sms_consent($1, $2, $3, '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[], $4, 'appointment_sms_consent_v3', 'public_booking')",
    [s.studioId, clientId, phone, WORDING],
  );
  await adminQuery(
    `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz + interval '5 minutes', 5, 0, $5::timestamptz + interval '5 minutes', 'confirmed')`,
    [visitId, s.studioId, clientId, s.practitionerId, starts.toISOString()],
  );
  const send = async () => {
    const row = async (sql: string, id: string) => JSON.parse(JSON.stringify((await adminQuery(sql, [id])).rows[0]));
    const studio = await row("select * from public.studios where id = $1", s.studioId);
    const client = await row("select phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source from public.clients where id = $1", clientId);
    return sendBookingConfirmationSmsToClient({ admin: createAdminClient(), appointmentId: visitId, startsAt: starts, timezone: "America/New_York", studio, client, intakeUrl: null, manageUrl: null } as never);
  };
  const text = async () =>
    (await adminQuery("select id::text as id, status, provider_message_sid as sid from public.sms_outbound_messages where appointment_id = $1 and provider_message_sid is not null", [visitId])).rows[0] as { id: string; status: string; sid: string };
  return { phone, send, text };
}

function signed(path: string, account: { sid: string; key: string }, fields: Record<string, string>, key = account.key): Request {
  const form: Record<string, string> = { AccountSid: account.sid, ...fields };
  const payload = Object.keys(form).sort().reduce((all, name) => all + name + form[name], `${ORIGIN}${path}`);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    body: new URLSearchParams(form).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": createHmac("sha1", key).update(payload).digest("base64") },
  });
}
const report = (text: { id: string; sid: string }, status: string, code?: string, key?: string) =>
  messageStatus(signed(`/api/twilio/message-status?m=${text.id}`, OWN, { From: NUMBER, MessageSid: text.sid, MessageStatus: status, ...(code ? { ErrorCode: code } : {}) }, key));
const say = (phone: string, word: string) => inboundSms(signed("/api/twilio/inbound-sms", OWN, { Body: word, From: phone, MessageSid: newSid(), To: NUMBER }));

describe("a US studio's own number, with made-up answers of Twilio", () => {
  it("no text leaves before the approval: not in review, not after a refusal, not after the corrected request", async () => {
    const visit = await booked(US);
    expect(await checkAfter({ status: "PENDING_REVIEW" })).toEqual({ result: "recorded", status: "pending" });
    expect(await visit.send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(await checkAfter({ status: "TWILIO_REJECTED", code: 30498 })).toEqual({ result: "recorded", status: "requires_information" });
    expect(await visit.send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(await checkAfter({ status: "PENDING_REVIEW" })).toEqual({ result: "recorded", status: "pending" });
    expect(await visit.send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(sent, "not from the shared Canadian number either").toEqual([]);
  });

  it("Twilio approves while Hone's switch for US texts is closed: the number is ready, and still no text leaves", async () => {
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "");
    expect(await checkAfter({ status: "TWILIO_APPROVED" })).toEqual({ result: "recorded", status: "approved", activated: true });
    expect((await adminQuery("select status from public.studio_sms_senders where studio_id = $1", [US.studioId])).rows).toEqual([{ status: "active" }]);
    waited = await booked(US);
    for (const value of ["", "false", "TRUE", "1"]) {
      vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", value);
      expect(await waited.send(), value).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    }
    await checkAfter({ status: "TWILIO_APPROVED" });
    expect(sent, "not from the shared Canadian number either").toEqual([]);
  });

  it("the switch opens: the visit booked before gets nothing late, and the next text leaves from the studio's own number and account", async () => {
    await checkAfter({ status: "TWILIO_APPROVED" });
    expect(sent).toEqual([]);
    expect(await waited.text(), "nothing was put aside for later").toBeUndefined();
    const visit = await booked(US);
    expect(await visit.send()).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ account: OWN.sid, authorization: basic(OWN) });
    expect(sent[0]!.form.get("To")).toBe(visit.phone);
    expect(sent[0]!.form.get("MessagingServiceSid")).toBe(SERVICE_SID);
    expect(sent[0]!.form.toString()).not.toContain(encodeURIComponent(SHARED_FROM));
    expect(sent[0]!.form.get("Body")).toContain("Maple Walk Studio");
    const text = await visit.text();
    expect(sent[0]!.form.get("StatusCallback")).toBe(`${ORIGIN}/api/twilio/message-status?m=${text.id}`);
    expect((await report(text, "delivered")).status).toBe(200);
    expect((await visit.text()).status).toBe("delivered");
  });

  it("a Canadian studio's text goes through the older account and the shared number at the same time", async () => {
    const visit = await booked(CA, randomNanpTestNumber("604"));
    expect(await visit.send()).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ account: OLDER.sid, authorization: basic(OLDER) });
    expect(sent[0]!.form.get("From")).toBe(SHARED_FROM);
    expect(sent[0]!.form.get("MessagingServiceSid")).toBeNull();
  });

  it("a failed delivery is recorded for the owner, and only a report signed with this account's key counts", async () => {
    const visit = await booked(US);
    await visit.send();
    const text = await visit.text();
    expect((await report(text, "undelivered", "30007", OLDER.key)).status, "signed with the older account's key").toBe(403);
    expect((await visit.text()).status).toBe("accepted");
    for (let i = 0; i < 2; i += 1) expect((await report(text, "undelivered", "30007")).status).toBe(200);
    expect((await visit.text()).status).toBe("undelivered");
  });

  it("after the carrier's final refusal the same phone gets no second text", async () => {
    const first = await booked(US);
    await first.send();
    expect((await report(await first.text(), "undelivered", "30034")).status).toBe(200);
    sent = [];
    const second = await booked(US, first.phone);
    expect(await second.send()).toMatchObject({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(sent).toEqual([]);
  });

  it("STOP to the studio's number ends its texts, HELP names the studio, and START brings the texts back", async () => {
    const client = await booked(US);
    expect((await say(client.phone, "STOP")).status).toBe(200);
    expect(await client.send()).toMatchObject({ ok: false, skipped: true, reason: "stopped" });
    expect(await (await say(client.phone, "HELP")).text()).toContain("Maple Walk Studio");
    expect((await say(client.phone, "START")).status).toBe(200);
    expect(sent).toEqual([]);
    expect(await client.send()).toMatchObject({ ok: true });
    expect(sent.map((s) => s.account)).toEqual([OWN.sid]);
  });

  it("the plan ends: no text leaves and Twilio is not asked, STOP, HELP and START still work, and the texts come back with the plan", async () => {
    const planEndsIn = (days: number) =>
      adminTx(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.hone_studio_agreements set arrangement = 'free_until', free_through = current_date + $2::int, free_ends_at = now() + make_interval(days => $2::int), grace_days = 0 where studio_id = $1", [US.studioId, days]);
      });
    const client = await booked(US);
    await planEndsIn(-3);
    expect(await client.send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect((await say(client.phone, "STOP")).status).toBe(200);
    expect(await (await say(client.phone, "HELP")).text()).toContain("Maple Walk Studio");
    await planEndsIn(30);
    expect(await client.send(), "the STOP from the time without a plan counts").toMatchObject({ ok: false, skipped: true, reason: "stopped" });
    expect(sent).toEqual([]);
    await planEndsIn(-3);
    expect((await say(client.phone, "START")).status).toBe(200);
    expect(await client.send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    await planEndsIn(30);
    expect(await client.send()).toMatchObject({ ok: true });
    expect(sent.map((s) => s.account)).toEqual([OWN.sid]);
  });

  it("Hone's switch for US texts closed: nothing is sent, and nothing falls back to the Canadian number", async () => {
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "");
    expect(await (await booked(US)).send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(sent).toEqual([]);
  });

  it("an approval that Twilio takes back stops the texts at the next check", async () => {
    expect(await checkAfter({ status: "TWILIO_REJECTED", code: 30498 })).toEqual({ result: "recorded", status: "requires_information" });
    expect(await (await booked(US)).send()).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(sent).toEqual([]);
  });

  it("a new approval while the switch is open turns texting on again", async () => {
    expect(await checkAfter({ status: "PENDING_REVIEW" })).toEqual({ result: "recorded", status: "pending" });
    expect(await checkAfter({ status: "TWILIO_APPROVED" })).toMatchObject({ result: "recorded", status: "approved" });
    expect(await (await booked(US)).send()).toMatchObject({ ok: true });
    expect(sent.map((s) => s.account)).toEqual([OWN.sid]);
  });
});
