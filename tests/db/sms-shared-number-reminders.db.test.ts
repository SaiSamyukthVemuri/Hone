import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { send24hReminderSmsToClient, send2hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { canadaAsItIs, letItText } from "./helpers/shared-texting";

// HON-93 (12 Dec): the texting studios use today (24-hour and 2-hour reminders) on the shared number for two listed Canadian studios, on the
// real database: the shared number sends, each text names its own studio, consent is per studio, and a STOP to the shared number
// suppresses every studio using it until START. Only the provider call is faked.

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const SHARED_FROM = "+16045550164";
const NAMES = { first: "Cedar Room Lashes", second: "Maple Hall Brows", unlisted: "Birch Lane Studio" } as const;
const WORDING = "Text me appointment confirmations and reminders.\nMsg & data rates may apply.";

let FIRST: SeededStudio;
let SECOND: SeededStudio;
let UNLISTED: SeededStudio;
let fetchMock: ReturnType<typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>>;
const realFetch = globalThis.fetch;
let putCanadaBack: () => Promise<void>;
const ENV = ["VERCEL", "VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "TWILIO_WEBHOOK_BASE_URL", "HONE_SMS_STUDIO_ALLOWLIST", "HONE_SMS_SHARED_SENDER_COUNTRIES", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "OPS_ALERT_EMAILS"] as const;

beforeAll(async () => {
  putCanadaBack = await canadaAsItIs();
  FIRST = await seedStudio("shared-rem-first");
  SECOND = await seedStudio("shared-rem-second");
  UNLISTED = await seedStudio("shared-rem-unlisted");
  for (const [s, name] of [[FIRST, NAMES.first], [SECOND, NAMES.second], [UNLISTED, NAMES.unlisted]] as const) {
    await adminQuery(`update public.studios set name = $2, timezone='America/Vancouver', send_24h_sms_reminders = true, send_2h_sms_reminders = true where id = $1`, [s.studioId, name]);
  }
});
afterAll(async () => {
  await putCanadaBack();
  await closePool();
});
beforeEach(() => {
  for (const k of ENV) vi.stubEnv(k, "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"0".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "dummy-twilio-token");
  vi.stubEnv("TWILIO_FROM_NUMBER", SHARED_FROM);
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", `${FIRST.studioId},${SECOND.studioId}`);
  fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(new Response(JSON.stringify({ sid: `SM${randomUUID().replace(/-/g, "")}`, status: "queued" }), { status: 201 })));
  const twilio = withNoProviderStop(fetchMock);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(input instanceof Request ? input.url : String(input)).hostname === "api.twilio.com" ? twilio(input, init) : realFetch(input, init),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

let slot = 0;
const nameOf = (s: SeededStudio) => (s === FIRST ? NAMES.first : s === SECOND ? NAMES.second : NAMES.unlisted);
async function client(studio: SeededStudio, phone: string, consented: boolean): Promise<string> {
  const id = randomUUID();
  const national = phone.slice(2);
  await adminQuery(`insert into public.clients (id, studio_id, name, phone, sms_consent_at) values ($1, $2, 'Shared-number client', $3, $4)`, [
    id,
    studio.studioId,
    `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`,
    consented ? new Date().toISOString() : null,
  ]);
  if (consented) {
    await adminQuery(
      `select public.record_sms_consent($1, $2, $3, '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[], $4, 'appointment_sms_consent_v3', 'public_booking')`,
      [studio.studioId, id, phone, WORDING],
    );
  }
  return id;
}
async function remind(kind: "24h" | "2h", studio: SeededStudio, clientId: string, phone: string, consented = true) {
  slot += 1;
  const starts = new Date(Date.now() + ((kind === "24h" ? 24 * 60 : 120) + slot * 30) * 60_000);
  const ends = new Date(starts.getTime() + 5 * 60_000);
  const appt = await adminQuery(
    `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, 5, 0, $5, 'confirmed') returning id`,
    [studio.studioId, clientId, studio.practitionerId, starts.toISOString(), ends.toISOString()],
  );
  const appointmentId = String(appt.rows[0]!.id);
  const send = kind === "24h" ? send24hReminderSmsToClient : send2hReminderSmsToClient;
  const result = await send({
    admin,
    appointmentId,
    clientId,
    window: { startIso: new Date(starts.getTime() - 3_600_000).toISOString(), endIso: new Date(starts.getTime() + 3_600_000).toISOString() },
    timezone: "America/Vancouver",
    studio: { id: studio.studioId, name: nameOf(studio), send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: { phone, sms_consent_at: consented ? new Date().toISOString() : null, sms_opted_out_at: null, sms_opt_out_source: null },
    manageUrlFor: () => null,
    intakeUrl: null,
  } as never);
  return { result, appointmentId };
}
const sentForms = () => fetchMock.mock.calls.map((c) => new URLSearchParams(String((c[1] as RequestInit).body)));
const ledger = async (appointmentId: string) =>
  (await adminQuery(`select studio_id, purpose, status from public.sms_outbound_messages where appointment_id = $1`, [appointmentId])).rows;
const keyword = (phone: string, kind: "stop" | "start") =>
  adminQuery(`select public.record_sms_keyword($1, $2, $3, $4) as r`, [SHARED_FROM, phone, kind, `SM${randomUUID().replace(/-/g, "")}`]).then((r) => String(r.rows[0]!.r));

describe("reminders on the shared number, for two listed Canadian studios", () => {
  it("24-hour and 2-hour reminders leave From the shared number, each naming its own studio, recorded against that studio", async () => {
    const phone = randomNanpTestNumber("604");
    for (const studio of [FIRST, SECOND]) {
      const id = await client(studio, phone, true);
      for (const kind of ["24h", "2h"] as const) {
        fetchMock.mockClear();
        const { result, appointmentId } = await remind(kind, studio, id, phone);
        expect(result).toMatchObject({ ok: true });
        const [form] = sentForms();
        expect(sentForms()).toHaveLength(1);
        expect(form!.get("From")).toBe(SHARED_FROM);
        expect(form!.get("MessagingServiceSid")).toBeNull();
        expect(form!.get("To")).toBe(phone);
        expect(form!.get("Body")).toContain(nameOf(studio));
        expect(form!.get("Body")).not.toContain(nameOf(studio === FIRST ? SECOND : FIRST));
        expect(await ledger(appointmentId)).toEqual([{ studio_id: studio.studioId, purpose: `appointment_reminder_${kind}`, status: "accepted" }]);
      }
    }
  });
  it("consent is per studio: the same phone consented at one studio gets nothing from the other", async () => {
    const phone = randomNanpTestNumber("604");
    await client(FIRST, phone, true);
    const unconsented = await client(SECOND, phone, false);
    const { result, appointmentId } = await remind("24h", SECOND, unconsented, phone, false);
    expect(result).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await ledger(appointmentId)).filter((r) => r.status === "accepted")).toEqual([]);
  });
  it("an unlisted Canadian studio never uses the shared number, even for a consented client", async () => {
    const phone = randomNanpTestNumber("604");
    const id = await client(UNLISTED, phone, true);
    const { result, appointmentId } = await remind("24h", UNLISTED, id, phone);
    expect(result).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await ledger(appointmentId)).toEqual([]);
  });
  it("the rule of 0663 is enough for another studio, with the setting untouched, and changes nothing about how the listed studio texts", async () => {
    const phone = randomNanpTestNumber("604");
    const [atFirst, atNew] = [await client(FIRST, phone, true), await client(UNLISTED, phone, true)];
    const asTwilioSeesIt = async (studio: SeededStudio, id: string) => {
      fetchMock.mockClear();
      const { result, appointmentId } = await remind("24h", studio, id, phone);
      expect(result).toMatchObject({ ok: true });
      const [url, init] = fetchMock.mock.calls[0]!;
      const form = sentForms()[0]!;
      const body = form.get("Body")!;
      const [row] = (await adminQuery("select id, provider_message_sid as sid from public.sms_outbound_messages where appointment_id = $1", [appointmentId])).rows as Array<{ id: string; sid: string }>;
      form.delete("Body");
      return { request: { url: String(url), headers: Object.fromEntries(new Headers(init!.headers)), form: [...form.entries()].filter(([key]) => key !== "StatusCallback") }, body, row: row! };
    };
    const before = await asTwilioSeesIt(FIRST, atFirst);
    const stoppedLongAgo = randomNanpTestNumber("604");
    const stopped = await client(UNLISTED, stoppedLongAgo, true);
    await keyword(stoppedLongAgo, "stop");

    await letItText(UNLISTED);
    expect(process.env.HONE_SMS_STUDIO_ALLOWLIST).toBe(`${FIRST.studioId},${SECOND.studioId}`);

    fetchMock.mockClear();
    expect((await remind("24h", UNLISTED, stopped, stoppedLongAgo)).result, "a STOP from before this studio texted").toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
    const joined = await asTwilioSeesIt(UNLISTED, atNew);
    const after = await asTwilioSeesIt(FIRST, atFirst);
    expect(after.request, "same account, key, number and service").toEqual(before.request);
    expect(joined.request).toEqual(before.request);
    expect([before.body, after.body, joined.body].map((body) => body.startsWith(`Reminder from ${NAMES.first}: `) ? "first" : body.startsWith(`Reminder from ${NAMES.unlisted}: `) ? "new" : body)).toEqual(["first", "first", "new"]);

    const delivered = (row: { id: string; sid: string }) => adminQuery("select studio_id from public.record_sms_delivery_status($1, $2, 'delivered', null)", [row.id, row.sid]);
    expect((await delivered(joined.row)).rows, "one number, but each report lands at its own studio").toEqual([{ studio_id: UNLISTED.studioId }]);
    expect((await delivered(after.row)).rows).toEqual([{ studio_id: FIRST.studioId }]);
    await keyword(phone, "stop");
    for (const [studio, id] of [[FIRST, atFirst], [UNLISTED, atNew]] as const) expect((await remind("2h", studio, id, phone)).result).toMatchObject({ ok: false });
  });
  it("a STOP to the shared number suppresses both studios' reminders to that phone; a START restores both", async () => {
    const phone = randomNanpTestNumber("604");
    const ids = { first: await client(FIRST, phone, true), second: await client(SECOND, phone, true) };
    expect(await keyword(phone, "stop")).toBe("recorded");
    for (const [studio, id] of [[FIRST, ids.first], [SECOND, ids.second]] as const) {
      const { result } = await remind("24h", studio, id, phone);
      expect(result).toMatchObject({ ok: false });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await keyword(phone, "start")).toBe("restored");
    for (const [studio, id] of [[FIRST, ids.first], [SECOND, ids.second]] as const) {
      const { result } = await remind("2h", studio, id, phone);
      expect(result).toMatchObject({ ok: true });
    }
    expect(sentForms().map((f) => [f.get("From"), f.get("To")])).toEqual([[SHARED_FROM, phone], [SHARED_FROM, phone]]);
  });
});
