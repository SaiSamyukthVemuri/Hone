import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
import { pagedSource, type FakeRow } from "@/tests/lib/sms/helpers/postgrest-pages";

// A STOP that Hone could not save must still stop every text. Twilio keeps its own record of each inbound message, so the
// sender asks that record too: it is there when Hone's database refused the write, and when Hone never answered at all.
const PHONE = "+16475550123";
const SID = `SM${"0f".repeat(16)}`;
const OTHER = "+16475550112";
const SHARED = "+16475550111";
const STOPPED_AT = "2026-12-01T10:00:00.000Z";
const STARTED_AT = "2026-12-01T11:00:00.000Z";
type Inbound = { sid?: string; to?: string; direction: string; from: string; body: string | null; num_media?: string };
const h = {
  clients: [] as FakeRow[],
  prospects: [] as FakeRow[],
  updateFails: false,
  databaseDown: false,
  inbound: [] as Inbound[],
  receipts: new Set<string>(),
  secondStop: null as string | null,
  stop: null as string | null,
  start: null as string | null,
  receiptsRead: "ok" as "ok" | "absent" | "error",
  list: "ok" as "ok" | "500" | "network" | "html" | "more" | "slow",
  listed: [] as URL[],
  texts: [] as string[],
};
const down = { data: null, error: { code: "57P03", message: "the database system is shutting down" } };
function admin(): SupabaseClient {
  return {
    from(table: string) {
      if (table === "audit_logs") return { insert: async () => (h.databaseDown ? down : { error: null }) };
      return {
        select: () => pagedSource(() => h.clients, { fail: () => h.databaseDown }).query(),
        update: (values: Record<string, unknown>) => ({
          eq: (_c: string, id: string) => ({
            is: async () => {
              if (h.updateFails || h.databaseDown) return down;
              Object.assign(h.clients.find((c) => c.id === id)!, values);
              return { error: null };
            },
          }),
        }),
      };
    },
    rpc(fn: string, args: Record<string, unknown> = {}) {
      if (h.databaseDown && fn !== "waitlist_prospect_suppression_candidates") return Promise.resolve(down);
      if (fn === "record_signed_sms_keyword") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.record_signed_sms_keyword(p_kind, p_phone) in the schema cache", hint: null } });
      if (fn === "record_sms_keyword") {
        if (h.updateFails) return Promise.resolve(down);
        h.receipts.add(String(args.p_message_sid));
        if (args.p_kind === "stop") Object.assign(h, { stop: STOPPED_AT, start: null });
        else if (h.stop) h.start = STARTED_AT;
        return Promise.resolve({ data: args.p_kind === "stop" ? "recorded" : h.stop ? "restored" : "noop", error: null });
      }
      if (fn === "record_sms_stop_holds" && h.updateFails) return Promise.resolve(down);
      if (fn === "sms_stop_event_state") return Promise.resolve({ data: { occurred_at: STOPPED_AT, lifted: h.start !== null }, error: null });
      if (fn === "unrecorded_twilio_messages") {
        if (h.receiptsRead === "error") return Promise.resolve(down);
        if (h.receiptsRead === "absent") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.unrecorded_twilio_messages(p_message_sids) in the schema cache", hint: null } });
        return Promise.resolve({ data: (args.p_message_sids as string[]).filter((sid) => !h.receipts.has(sid)), error: null });
      }
      if (fn === "sms_send_permission_facts") {
        const facts = permissionRpc(fn, args)!;
        const keywords = h.stop ? withRowStampFacts([{ sender: SHARED, last_stop_at: h.stop, last_start_at: h.start }], args.p_row_stop_at) : [];
        if (h.secondStop) keywords.push(...withRowStampFacts([
          { sender: OTHER, last_stop_at: h.secondStop, last_start_at: null },
        ], args.p_row_stop_at));
        return Promise.resolve({ ...facts, data: { ...(facts.data as object), keywords } });
      }
      if (fn === "waitlist_sms_reconsent_entry") {
        return Promise.resolve({ data: [{ entry_id: args.p_entry_id ?? "entry-1", phone: PHONE, sms_consent: true }], error: null });
      }
      const known = permissionRpc(fn, args);
      if (known) return Promise.resolve(known);
      if (fn === "waitlist_prospect_suppression_candidates") return pagedSource(() => h.prospects, { fail: () => h.databaseDown }).query();
      if (fn === "suppress_waitlist_prospects") return Promise.resolve(h.updateFails || h.databaseDown ? down : { data: [], error: null });
      if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
      if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
      if (fn === "claim_appointment_reminder_v2") return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-12-10T15:00:00Z" })], error: null });
      if (fn === "claim_waitlist_invitation_sms" || fn === "claim_waitlist_join_ack_sms") {
        return Promise.resolve({
          data: [{
            result: "claimed", message_id: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z",
            sms_opted_out_at: null, mobile_verified_at: "2026-09-01T00:05:00Z", expires_at: "2026-12-10T15:00:00Z",
          }],
          error: null,
        });
      }
      return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
    },
  } as unknown as SupabaseClient;
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/sms/twilio", async (original) => ({
  ...(await original<typeof import("@/lib/sms/twilio")>()),
  validateTwilioFormRequest: () => true,
}));
const { POST } = await import("@/app/api/twilio/inbound-sms/route");
const { send24hReminderSmsToClient, send2hReminderSmsToClient, sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");
const { sendWaitlistInvitationSms } = await import("@/lib/waitlist/delivery/sms");
const { sendWaitlistJoinAckSms } = await import("@/lib/waitlist/delivery/join-ack-sms");
const { startMobileVerification } = await import("@/lib/waitlist/mobile-verification-server");
const { firstBookingSmsFingerprint } = await import("@/lib/booking/first-booking-sms");
const { TwilioVerifyProvider } = await import("@/lib/waitlist/mobile-verification/twilio-verify-provider");
const { lookupPhoneWideSuppression } = await import("@/lib/sms/phone-suppression-lookup");

// An invitation is not texted at night, so its test never reads the real clock.
const DAYTIME = Date.parse("2026-12-10T17:00:00Z");
const twilio = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input));
  if (init?.method === "POST") {
    h.texts.push(String(new URLSearchParams(String(init.body)).get("To")));
    return new Response(JSON.stringify({ sid: SID, status: "pending" }), { status: 201 });
  }
  h.listed.push(url);
  if (h.list === "network") throw new TypeError("fetch failed");
  if (h.list === "slow") return new Promise((_, fail) => init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason)));
  if (h.list === "500") return new Response(JSON.stringify({ messages: [] }), { status: 500 });
  if (h.list === "html") return new Response("<html>");
  const messages = h.inbound.filter((m) => m.from === url.searchParams.get("From"));
  return new Response(JSON.stringify({ messages, next_page_uri: h.list === "more" ? "/2010-04-01/next" : null }));
};
/** The client's phone sends a text: Twilio keeps it, then calls Hone. */
async function clientTexts(body: string) {
  const sid = `SM${String(h.inbound.length).padStart(32, "0")}`;
  h.inbound.unshift({ sid, direction: "inbound", from: PHONE, to: SHARED, body });
  const res = await POST(new Request("https://hone.care/api/twilio/inbound-sms", {
    method: "POST",
    headers: { "x-twilio-signature": "sig" },
    body: new URLSearchParams({ From: PHONE, To: SHARED, Body: body, MessageSid: sid }).toString(),
  }));
  return res.status;
}
const studio = { id: "s1", name: "Studio", timezone: "America/Toronto", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
const client = { phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
const reminder = () => ({
  admin: admin(), appointmentId: "a1", studio, client, intakeUrl: null, manageUrlFor: () => null, timezone: "America/Toronto",
  clientId: "00000000-0000-4000-8000-000000000003",
  window: { startIso: "2026-12-10T14:00:00Z", endIso: "2026-12-10T16:00:00Z" },
});
const started: string[] = [];
const PATHS: Array<[string, () => Promise<unknown>]> = [
  ["booking confirmation", () => sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "a1", startsAt: new Date("2026-12-10T15:00:00Z"), timezone: "America/Toronto", studio, client, intakeUrl: null, manageUrl: null })],
  ["24 hour reminder", () => send24hReminderSmsToClient(reminder())],
  ["2 hour reminder", () => send2hReminderSmsToClient(reminder())],
  ["waitlist invitation", () => sendWaitlistInvitationSms({ admin: admin(), studio, invitationId: "i1", invitationUrl: "https://hone.care/invitation/x", nowMs: DAYTIME })],
  ["waitlist acknowledgement", () => sendWaitlistJoinAckSms({ admin: admin(), studio, entryId: "e1" })],
  ["verification code", () => startMobileVerification({ entryId: "e1", studioId: "s1", storedPhone: PHONE }, {
    start: async ({ e164 }: { e164: string }) => { started.push(e164); return "started" as const; },
  } as never)],
];
const sent = () => h.texts.length + started.length;

beforeEach(() => {
  Object.assign(h, { clients: [{ id: "c1", studio_id: "s1", phone: PHONE, sms_opted_out_at: null }], prospects: [], updateFails: false, databaseDown: false, inbound: [], receipts: new Set(), stop: null, start: null, receiptsRead: "ok", list: "ok", listed: [], texts: [] });
  h.secondStop = null;
  started.length = 0;
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"1".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
  vi.stubEnv("TWILIO_FROM_NUMBER", SHARED);
  vi.stubGlobal("fetch", vi.fn(twilio));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(PATHS)("%s", (name, send) => {
  it("control: goes out when nobody said STOP", async () => {
    await send();
    expect(sent()).toBe(1);
  });
  it("stays back after a STOP whose save failed", async () => {
    h.updateFails = true;
    expect(await clientTexts("STOP")).toBe(500);
    await send();
    expect(sent()).toBe(0);
  });
  it("stays back after a STOP during a database outage, once the database is back", async () => {
    h.databaseDown = true;
    expect(await clientTexts(" stop ")).toBe(500);
    h.databaseDown = false;
    await send();
    expect(sent()).toBe(0);
  });
  it.each(["ARRET", "Arrêt", " Arre\u0302t!! ", " LEAVE "])("does not send if the only record of %j is incoming history", async (body) => {
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, to: SHARED, body }];
    await send();
    expect(sent()).toBe(0);
  });
  it("an unreadable message direction holds a send instead of counting as outbound", async () => {
    h.inbound = [{ sid: SID, direction: "", from: PHONE, to: SHARED, body: "STOP" }];
    await send();
    expect(sent()).toBe(0);
  });
  it("a START after the unsaved STOP does not lift it", async () => {
    h.updateFails = true;
    await clientTexts("STOP");
    await clientTexts("START");
    await send();
    expect(sent()).toBe(0);
  });
  it.each(["500", "network", "html", "more"] as const)("stays back when Twilio's record cannot be read completely: %s", async (list) => {
    h.list = list;
    await send();
    expect(sent()).toBe(0);
  });
  it("a START after a saved STOP lifts it, though Twilio still lists that STOP; a code stays back", async () => {
    expect(await clientTexts("STOP")).toBe(200);
    h.clients = [{ id: "c1", studio_id: "s1", phone: PHONE, sms_opted_out_at: null }];
    expect(await clientTexts("START")).toBe(200);
    h.texts = [];
    await send();
    expect(sent()).toBe(name === "verification code" ? 0 : 1);
  });
  it("a saved STOP stays, and needs no question to Twilio", async () => {
    expect(await clientTexts("STOP")).toBe(200);
    h.inbound = [];
    await send();
    expect(sent()).toBe(0);
    expect(h.listed).toEqual([]);
  });
});

describe.each(PATHS.slice(0, 5))("%s during the shared-number hold", (_name, send) => {
  it.each(["shared", "dedicated"])("keeps an independent STOP after START on the %s number", async (role) => {
    // The test studio always sends from the same number. Vary which number is shared.
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
    vi.stubEnv("TWILIO_FROM_NUMBER", role === "shared" ? SHARED : OTHER);
    h.stop = STOPPED_AT;
    h.start = STARTED_AT;
    h.secondStop = "2026-12-01T10:30:00.000Z";
    await send();
    expect(h.texts).toEqual([]);
  });
});

describe("the question to Twilio", () => {
  const ask = (opts?: { recordedOnly: boolean }) => lookupPhoneWideSuppression(admin(), "(647) 555-0123", opts);
  it("names the client's phone as the sender, in the account that sends", async () => {
    expect(await ask()).toEqual({ ok: true, suppressed: false });
    expect(h.listed).toHaveLength(1);
    expect(h.listed[0].pathname).toBe(`/2010-04-01/Accounts/AC${"1".repeat(32)}/Messages.json`);
    expect(Object.fromEntries(h.listed[0].searchParams)).toEqual({ From: PHONE, PageSize: "1000" });
  });
  it.each(["please stop", "REVOKE", "Stop!", "OPTOUT"])("the shared webhook and history agree on %s after a saved STOP and START", async (body) => {
    expect(await clientTexts(body)).toBe(200);
    expect(h.receipts.size).toBe(1);
    expect(await lookupPhoneWideSuppression(admin(), PHONE, { scope: "appointment", sender: SHARED })).toEqual({ ok: true, suppressed: true });
    expect(await clientTexts("START")).toBe(200);
    expect(h.receipts.size).toBe(2);
    // Verification stays blocked after any STOP. A restored appointment is checked per sender.
    const scope = { scope: "appointment", sender: SHARED } as const;
    expect(await lookupPhoneWideSuppression(admin(), PHONE, { ...scope, recordedOnly: true })).toEqual({ ok: true, suppressed: false });
    expect(await lookupPhoneWideSuppression(admin(), PHONE, scope)).toEqual({ ok: true, suppressed: false });
    expect(await ask()).toEqual({ ok: true, suppressed: true });
  });
  it.each(["", "2026-01-01"])("a shared opt-out holds until a same-number START on both sides of the hold date (%s)", async (day) => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", day);
    const check = () => lookupPhoneWideSuppression(admin(), PHONE, { scope: "appointment", sender: SHARED });
    for (const body of ["please stop", "REVOKE"]) {
      expect(await clientTexts(body)).toBe(200);
      expect(await check()).toEqual({ ok: true, suppressed: true });
      expect(await clientTexts("START")).toBe(200);
      expect(await check()).toEqual({ ok: true, suppressed: false });
    }
  });
  it("holds a wider opt-out when the receiving number is missing from history", async () => {
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, body: "please stop" }];
    expect(await ask()).toEqual({ ok: true, suppressed: true });
  });
  it("another person's STOP and an ordinary text change nothing", async () => {
    h.inbound = [{ direction: "inbound", from: "+16475550199", body: "STOP" }, { direction: "inbound", from: PHONE, body: "please don't stop" }];
    expect(await ask()).toEqual({ ok: true, suppressed: false });
  });
  it("a message whose text Twilio no longer holds is not read as consent", async () => {
    h.inbound = [{ direction: "inbound", from: PHONE, body: null }];
    expect(await ask()).toEqual({ ok: false });
  });
  it.each([[" \t ", "0"], ["", "broken"], ["", "0.5"], ["", "Infinity"]])("treats %j with media count %s as incomplete", async (body, num_media) => {
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, body, num_media }];
    expect(await ask()).toEqual({ ok: false });
  });
  it.each([undefined, false, 0, ""])("holds a read with unknown pagination %j", async (cursor) => {
    vi.stubGlobal("fetch", async () => Response.json({ messages: [], next_page_uri: cursor }));
    expect(await ask()).toEqual({ ok: false });
    expect(sent()).toBe(0);
  });
  it("an empty message holds, unless it was a picture", async () => {
    h.inbound = [{ direction: "inbound", from: PHONE, body: "", num_media: "1" }];
    expect(await ask()).toEqual({ ok: true, suppressed: false });
    h.inbound = [{ direction: "inbound", from: PHONE, body: "", num_media: "0" }];
    expect(await ask()).toEqual({ ok: false });
  });
  it("waits 5 seconds and no longer, then holds the text", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(), 5);
      return c.signal;
    });
    h.list = "slow";
    expect(await ask()).toEqual({ ok: false });
    expect(limit).toHaveBeenCalledWith(5_000);
  });
  it("a real verification code asks first too; a preview sends no real code", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }));
    vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k1");
    vi.stubEnv("HONE_MOBILE_VERIFICATION_LIVE", "true");
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "s1");
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", `VA${"2".repeat(32)}`);
    const start = () => startMobileVerification({ entryId: "e1", studioId: "s1", storedPhone: PHONE }, new TwilioVerifyProvider());
    expect(await start()).toEqual({ ok: true });
    expect(h.texts).toEqual([PHONE]);
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, body: "STOP" }];
    expect(await start()).toEqual({ ok: false, code: "opted_out" });
    h.inbound = [];
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await start()).toEqual({ ok: false, code: "unavailable" });
    expect(h.texts).toEqual([PHONE]);
  });
  it("a consent is not accepted from a phone with an unsaved STOP; the page itself does not ask", async () => {
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, body: "STOP" }];
    const person = { phone: PHONE, sms_consent_at: null, sms_opted_out_at: null };
    expect(await firstBookingSmsFingerprint(admin(), person, { recordedOnly: true })).not.toBeNull();
    expect(h.listed).toEqual([]);
    expect(await firstBookingSmsFingerprint(admin(), person)).toBeNull();
  });
  it("is not asked without credentials", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    expect(await ask()).toEqual({ ok: true, suppressed: false });
    expect(h.listed).toEqual([]);
  });
  it("is not asked by a page that only shows the state", async () => {
    expect(await ask({ recordedOnly: true })).toEqual({ ok: true, suppressed: false });
    expect(h.listed).toEqual([]);
  });
  it("never logs the number or the text", async () => {
    h.inbound = [{ sid: SID, direction: "inbound", from: PHONE, body: "STOP" }];
    expect(await ask()).toEqual({ ok: true, suppressed: true });
    const logs = JSON.stringify([vi.mocked(console.error).mock.calls, vi.mocked(console.log).mock.calls]);
    expect(logs).toContain("sms_unsaved_stop_held");
    expect(logs).not.toContain("6475550123");
  });
});
