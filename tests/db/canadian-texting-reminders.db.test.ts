import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
// The DB suite shares a database. Other fixtures also leave visits due for email and SMS.
vi.mock("@/lib/cron/reminder-candidate-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-candidate-query")>();
  return {
    ...actual,
    buildReminderCandidateQuery: (...args: Parameters<typeof actual.buildReminderCandidateQuery>) =>
      actual.buildReminderCandidateQuery(...args).eq("studio_id", S.studioId),
  };
});
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  return {
    ...actual,
    createUpstashReminderScanCoordinator: () => ({
      acquire: async () => "offline-fixture",
      rotation: async () => ({ version: 1 as const, next: "sms24h" as const, known: [] }),
      checkpoint: async () => null,
      renew: async () => true,
      release: async () => undefined,
      save: async () => true,
    }),
  };
});
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: async () => undefined }));
vi.mock("@/lib/platform-leads/alert-delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform-leads/alert-delivery")>()),
  recoverLeadAlertsOnReminderTrigger: async () => ({ ran: false as const, reason: "not_due" }),
}));
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { GET as runReminders } from "@/app/api/cron/appointment-reminders/route";
import { POST as inboundSms } from "@/app/api/twilio/inbound-sms/route";
import { POST as messageStatus } from "@/app/api/twilio/message-status/route";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { canadaAsItIs, letItText } from "./helpers/shared-texting";

/**
 * The reminders of a Canadian studio as the scheduler sends them: the real job, the real addresses Twilio calls and the real database. Made up are
 * Twilio's answer and the scheduler's own store, which the browser lane has not. canadian-texting-journey.spec.ts walks the rest.
 */

const HOUR = 3_600_000;
const SHARED_FROM = "+16045550164";
const ORIGIN = "http://localhost:3000";
const KEY = "dummy-twilio-token";
const ACCOUNT = `AC${"0".repeat(32)}`;
const CRON = "dummy-cron-secret";
const WORDING = "Text me appointment confirmations and reminders.\nMsg & data rates may apply.";

/** Reminders wait outside 8 AM to 9 PM of the studio, so its clock is one where it is the middle of the day now. */
const MIDDAY_ZONE = ["Pacific/Honolulu", "America/Los_Angeles", "America/Toronto", "Europe/London", "Asia/Dubai", "Asia/Kolkata", "Asia/Tokyo", "Pacific/Auckland"].find((timeZone) => {
  const hour = Number(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", hour: "numeric" }).format(new Date()));
  return hour >= 10 && hour < 17;
})!;

let S: SeededStudio;
let putCanadaBack: () => Promise<void>;
let keywordsBefore = 0;
let twilio: ReturnType<typeof vi.fn<(form: URLSearchParams) => Response>>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  putCanadaBack = await canadaAsItIs();
  keywordsBefore = Number((await adminQuery("select coalesce(max(seq), 0) as seq from public.sms_keyword_events")).rows[0]!.seq);
  S = await seedStudio("walk-reminders");
  await letItText(S);
  await adminQuery("update public.studios set name = 'Cedar Walk Studio', timezone = $2, buffer_minutes = 0, send_24h_sms_reminders = true, send_2h_sms_reminders = true where id = $1", [S.studioId, MIDDAY_ZONE]);
});
afterAll(async () => {
  await putCanadaBack();
  // A STOP here is stored as a hash, and after one the database refuses every reader without hashes, which other test files are.
  await adminQuery(`begin; set local session_replication_role = replica; delete from public.sms_keyword_events where seq > ${keywordsBefore}; commit`);
  await closePool();
});
beforeEach(() => {
  for (const name of ["VERCEL", "VERCEL_ENV", "TWILIO_MESSAGING_SERVICE_SID", "HONE_SMS_STUDIO_ALLOWLIST", "HONE_SMS_SHARED_SENDER_COUNTRIES", "OPS_ALERT_EMAILS", "RESEND_API_KEY"]) vi.stubEnv(name, "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", ACCOUNT);
  vi.stubEnv("TWILIO_AUTH_TOKEN", KEY);
  vi.stubEnv("TWILIO_FROM_NUMBER", SHARED_FROM);
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", ORIGIN);
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", ORIGIN);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
  vi.stubEnv("CRON_SECRET", CRON);
  twilio = vi.fn(() => new Response(JSON.stringify({ sid: newSid(), status: "queued" }), { status: 201 }));
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // Before each text Hone asks Twilio for a STOP that it missed. There is none.
    if (url.hostname === "api.twilio.com" && init?.method !== "POST") return Promise.resolve(new Response(JSON.stringify({ messages: [] })));
    if (url.hostname === "api.twilio.com") return Promise.resolve(twilio(new URLSearchParams(String(init?.body))));
    return url.origin === new URL(E2E_SUPABASE_URL).origin ? realFetch(input, init) : Promise.reject(new Error(`no other address in this test: ${url.hostname}`));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const newSid = () => `SM${randomUUID().replace(/-/g, "")}`;

async function client(): Promise<{ id: string; phone: string }> {
  const [id, phone] = [randomUUID(), randomNanpTestNumber("604")];
  await adminQuery("insert into public.clients (id, studio_id, name, phone, sms_consent_at) values ($1, $2, 'Walk client', $3, now())", [id, S.studioId, phone]);
  await adminQuery(
    "select public.record_sms_consent($1, $2, $3, '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[], $4, 'appointment_sms_consent_v3', 'public_booking')",
    [S.studioId, id, phone, WORDING],
  );
  return { id, phone };
}

const visits = { 24: 0, 2: 0 };
/** Each visit starts when the last one of its kind ends. Five minutes is the shortest visit the database takes, and a reminder goes within 15 minutes of its hour. */
async function visit(clientId: string, inHours: 24 | 2): Promise<string> {
  const starts = new Date(Date.now() + inHours * HOUR + (visits[inHours]++ - 1) * 5 * 60_000);
  const ends = new Date(starts.getTime() + 5 * 60_000);
  const made = await adminQuery(
    `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, 5, 0, $5, 'confirmed') returning id`,
    [S.studioId, clientId, S.practitionerId, starts.toISOString(), ends.toISOString()],
  );
  return String(made.rows[0]!.id);
}

async function run(phone: string): Promise<URLSearchParams[]> {
  const before = twilio.mock.calls.length;
  const answer = await runReminders(new Request(`${ORIGIN}/api/cron/appointment-reminders`, { headers: { authorization: `Bearer ${CRON}` } }));
  expect(answer.status).toBe(200);
  const sent = twilio.mock.calls.slice(before).map(([form]) => form);
  for (const form of sent) expect(form.get("To")).toBe(phone);
  return sent;
}

const ledger = async (appointmentId: string) =>
  (await adminQuery("select id::text as id, purpose, status, provider_message_sid as sid from public.sms_outbound_messages where appointment_id = $1 order by created_at", [appointmentId])).rows as { id: string; purpose: string; status: string; sid: string | null }[];

function signed(path: string, fields: Record<string, string>): Request {
  const form: Record<string, string> = { AccountSid: ACCOUNT, ...fields };
  const payload = Object.keys(form).sort().reduce((all, name) => all + name + form[name], `${ORIGIN}${path}`);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    body: new URLSearchParams(form).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": createHmac("sha1", KEY).update(payload).digest("base64") },
  });
}
const say = async (phone: string, word: string) => (await inboundSms(signed("/api/twilio/inbound-sms", { Body: word, From: phone, MessageSid: newSid(), To: SHARED_FROM }))).status;

describe("a Canadian studio's reminders, by the job that sends them", () => {
  it.each([
    [24, "appointment_reminder_24h"],
    [2, "appointment_reminder_2h"],
  ] as const)("a visit in %i hours gets one reminder, and the next runs send no second one", async (inHours, purpose) => {
    const c = await client();
    const id = await visit(c.id, inHours);
    const sent = await run(c.phone);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.get("From")).toBe(SHARED_FROM);
    expect(sent[0]!.get("Body")).toContain("Cedar Walk Studio");
    expect(await run(c.phone)).toEqual([]);
    const [text, ...more] = await ledger(id);
    expect(more).toEqual([]);
    expect(text).toMatchObject({ purpose, status: "accepted" });
    expect(sent[0]!.get("StatusCallback")).toBe(`${ORIGIN}/api/twilio/message-status?m=${text!.id}`);

    for (let i = 0; i < 2; i += 1) {
      expect((await messageStatus(signed(`/api/twilio/message-status?m=${text!.id}`, { From: SHARED_FROM, MessageSid: text!.sid!, MessageStatus: "delivered" }))).status).toBe(200);
    }
    expect((await ledger(id)).map((t) => t.status)).toEqual(["delivered"]);
  });

  it("a cancelled visit gets no reminder, and the visit that takes its place gets its own", async () => {
    const c = await client();
    const old = await visit(c.id, 24);
    await adminQuery("update public.appointments set status = 'cancelled', cancelled_at = now() where id = $1", [old]);
    const next = await visit(c.id, 2);
    expect(await run(c.phone)).toHaveLength(1);
    expect(await ledger(old)).toEqual([]);
    expect(await ledger(next)).toMatchObject([{ purpose: "appointment_reminder_2h", status: "accepted" }]);
  });

  it("no reminder after a STOP from the client's phone, and the reminder goes after START", async () => {
    const c = await client();
    await visit(c.id, 24);
    expect(await say(c.phone, "STOP")).toBe(200);
    expect(await run(c.phone)).toEqual([]);
    expect(await say(c.phone, "START")).toBe(200);
    expect(await run(c.phone)).toHaveLength(1);
  });

  it("no reminder while Hone pauses the studio, and the reminder goes when the pause ends", async () => {
    const c = await client();
    await visit(c.id, 24);
    const pause = async (on: boolean) =>
      expect((await adminQuery("select public.set_studio_sms_pause($1, $2, 'db-operator', 'synthetic pause of a database test') as r", [S.studioId, on])).rows).toEqual([{ r: on ? "paused" : "resumed" }]);
    await pause(true);
    expect(await run(c.phone)).toEqual([]);
    await pause(false);
    expect(await run(c.phone)).toHaveLength(1);
  });

  it("the owner's switch ends the reminders of one kind and leaves the other", async () => {
    const c = await client();
    await adminQuery("update public.studios set send_24h_sms_reminders = false where id = $1", [S.studioId]);
    const [day, hours] = [await visit(c.id, 24), await visit(c.id, 2)];
    expect(await run(c.phone)).toHaveLength(1);
    expect(await ledger(day)).toEqual([]);
    expect(await ledger(hours)).toMatchObject([{ status: "accepted" }]);
  });
});
