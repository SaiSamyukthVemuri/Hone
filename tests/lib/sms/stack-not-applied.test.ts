import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifySmsStackError } from "@/lib/sms/stack-objects";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { send24hReminderSmsToClient, sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { pagedSource, type FakeRow } from "@/tests/lib/sms/helpers/postgrest-pages";
import { stubEmptyProviderStopHistory, withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));

// (deploy before apply). absentFn is the shape PostgREST 12 returned for each stack function on an owned stack at main's chain
// (0454), captured 11 Dec. An EXISTING function called with unknown argument names returns the same shape with hint null, so absence is only
// read for #1941's own argument set, which later migrations keep callable (tests/db/sms-stack-not-applied.db.test.ts pins both).
const absentFn = (fn: string) => ({
  code: "PGRST202",
  details: `Searched for the function public.${fn} with parameters p_phone, p_studio_id or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.`,
  hint: null,
  message: `Could not find the function public.${fn}(p_phone, p_studio_id) in the schema cache`,
});
const signatureFn = (fn: string) => ({
  ...absentFn(fn),
  hint: `Perhaps you meant to call the function public.${fn}(p_phone, p_row_stop_at, p_studio_id)`,
});
const OTHER = { code: "08006", message: "connection failure", hint: null, details: null };
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout", hint: null, details: null };

describe("only a named stack object that does not exist reads as 'not applied'", () => {
  it("absent function: absent; same function with other arguments: signature; anything else: other", () => {
    expect(classifySmsStackError(absentFn("sms_send_permission_facts"), "sms_send_permission_facts")).toBe("absent");
    expect(classifySmsStackError(signatureFn("sms_send_permission_facts"), "sms_send_permission_facts")).toBe("signature");
    expect(classifySmsStackError(absentFn("some_other_function"), "sms_send_permission_facts")).toBe("other");
    expect(classifySmsStackError(OTHER, "sms_send_permission_facts")).toBe("other");
    expect(classifySmsStackError(TIMEOUT, "sms_send_permission_facts")).toBe("other");
    expect(classifySmsStackError(null, "sms_send_permission_facts")).toBe("other");
    expect(classifySmsStackError({ code: "42883", message: "function public.record_sms_keyword(text, text, text, text) does not exist" }, "record_sms_keyword")).toBe("absent");
    expect(classifySmsStackError({ code: "42883", message: "function public.sms_normalized_phone(text) does not exist" }, "record_sms_keyword")).toBe("other");
    expect(classifySmsStackError({ code: "PGRST205", message: "Could not find the table 'public.sms_keyword_events' in the schema cache" }, "sms_keyword_events")).toBe("absent");
    expect(classifySmsStackError({ code: "42P01", message: 'relation "public.sms_keyword_events" does not exist' }, "sms_keyword_events")).toBe("absent");
    expect(classifySmsStackError({ code: "42P01", message: 'relation "public.clients" does not exist' }, "sms_keyword_events")).toBe("other");
  });
});

function admin(facts: "absent" | "signature" | "other" | "timeout" | "throws", rows: { clients?: FakeRow[]; prospects?: FakeRow[] } = {}) {
  const rpcs: string[] = [];
  const clientSource = pagedSource(() => rows.clients ?? []);
  const prospectSource = pagedSource(() => rows.prospects ?? []);
  const client = {
    from(table: string) {
      if (table !== "clients") throw new Error(`unexpected table ${table}`);
      return clientSource.query();
    },
    rpc(fn: string) {
      rpcs.push(fn);
      if (fn === "sms_send_permission_facts") {
        if (facts === "throws") throw new Error("socket hang up");
        const error = facts === "absent" ? absentFn(fn) : facts === "signature" ? signatureFn(fn) : facts === "timeout" ? TIMEOUT : OTHER;
        return Promise.resolve({ data: null, error });
      }
      if (fn === "waitlist_prospect_suppression_candidates") return prospectSource.query();
      if (["resolve_approved_studio_sms_sender", "studio_sms_pause_state", "sms_legacy_stop_sender", "studio_sms_shared_fallback_refused"].includes(fn)) {
        if (facts === "absent") return Promise.resolve({ data: null, error: absentFn(fn) });
        const data =
          fn === "resolve_approved_studio_sms_sender" ? [] : fn === "studio_sms_pause_state" ? { paused: false } : fn === "studio_sms_shared_fallback_refused" ? false : { sender: null };
        return Promise.resolve({ data, error: null });
      }
      if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
      if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
      if (fn === "claim_appointment_reminder_v2") return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" })], error: null });
      if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      if (fn === "settle_sms_message") return Promise.resolve({ data: "settled", error: null });
      return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
    },
  } as unknown as SupabaseClient;
  return { client, rpcs };
}

const PHONE = "+16475550123";
const STAMP = "2026-09-01T10:00:00.000Z";
const stampedElsewhere = (source: string): FakeRow => ({ id: "c9", studio_id: "other", phone: PHONE, sms_opted_out_at: STAMP, sms_opt_out_source: source });

describe("the permission read", () => {
  it("an absent function is reported as not applied; every other failure is a plain failure (fails closed)", async () => {
    expect(await readSmsPermissionFacts(admin("absent").client, "s", PHONE)).toEqual({ ok: false, notApplied: true });
    for (const f of ["signature", "other", "timeout", "throws"] as const) {
      expect(await readSmsPermissionFacts(admin(f).client, "s", PHONE), f).toEqual({ ok: false });
    }
  });
  it("without the ledger, stamps cannot authorize texts and a row STOP still refuses", async () => {
    const base = { studioId: "s", phone: PHONE, smsType: "confirmation" as const, rowConsentAt: "2026-10-01T00:00:00Z" };
    expect(await checkAppointmentSmsPermission(admin("absent").client, { ...base, rowStopAt: null })).toEqual({ ok: false, reason: "permission_read_failed" });
    expect(await checkAppointmentSmsPermission(admin("absent").client, { ...base, rowStopAt: STAMP })).toEqual({ ok: false, reason: "stopped" });
    expect(await checkAppointmentSmsPermission(admin("other").client, { ...base, rowStopAt: null })).toEqual({ ok: false, reason: "permission_read_failed" });
    expect(await checkAppointmentSmsPermission(admin("signature").client, { ...base, rowStopAt: null })).toEqual({ ok: false, reason: "permission_read_failed" });
  });
});

describe("suppression still runs, unchanged, when the ledger is not applied (waitlist, Verify and appointment scopes)", () => {
  stubEmptyProviderStopHistory();

  for (const scope of [undefined, "appointment"] as const) {
    const label = scope ?? "waitlist and Verify";
    it(`${label}: a Twilio-STOP or practitioner stamp on any row for the phone suppresses; none does not`, async () => {
      for (const source of ["twilio_stop", "practitioner"]) {
        expect(await lookupPhoneWideSuppression(admin("absent", { clients: [stampedElsewhere(source)] }).client, PHONE, { scope }), source).toEqual({ ok: true, suppressed: true });
      }
      expect(await lookupPhoneWideSuppression(admin("absent", { prospects: [{ ...stampedElsewhere("twilio_stop"), id: "p1" }] }).client, PHONE, { scope })).toEqual({ ok: true, suppressed: true });
      expect(await lookupPhoneWideSuppression(admin("absent").client, PHONE, { scope })).toEqual({ ok: true, suppressed: false });
    });
    it(`${label}: any other read error still fails closed`, async () => {
      for (const f of ["signature", "other", "timeout", "throws"] as const) {
        expect(await lookupPhoneWideSuppression(admin(f).client, PHONE, { scope }), f).toEqual({ ok: false });
      }
    });
  }
});

describe("confirmation and reminder texts on a chain without 0409/0410", () => {
  const SENDER = "+15550001111";
  const STUDIO_ID = "55555555-5555-4555-8555-555555555555";
  const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "HONE_SMS_STUDIO_ALLOWLIST"] as const;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.VERCEL_ENV = "production";
    process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
    process.env.TWILIO_AUTH_TOKEN = "token";
    process.env.TWILIO_FROM_NUMBER = SENDER;
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
    delete process.env.SMS_PHONE_HASH_KEYS;
    delete process.env.SMS_PHONE_HASH_ACTIVE_KEY;
    process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO_ID;
    fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
    vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const studio = { id: STUDIO_ID, name: "Studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
  const consented = { phone: PHONE, sms_consent_at: "2026-10-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null };
  const confirm = (a: ReturnType<typeof admin>, client: Record<string, unknown> = consented) =>
    sendBookingConfirmationSmsToClient({
      admin: a.client, appointmentId: "a", startsAt: new Date("2026-10-08T15:00:00Z"), timezone: "America/Toronto",
      studio: studio as never, client: client as never, intakeUrl: null, manageUrl: null,
    });
  const remind = (a: ReturnType<typeof admin>, client: Record<string, unknown> = consented) =>
    send24hReminderSmsToClient({
      admin: a.client, appointmentId: "00000000-0000-4000-8000-000000000001",
      clientId: "00000000-0000-4000-8000-000000000003",
      window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" }, timezone: "America/Toronto",
      studio: studio as never, client: client as never, manageUrlFor: () => null,
    });
  const sentFrom = () => fetchMock.mock.calls.map((c) => new URLSearchParams(String((c[1] as RequestInit).body)).get("From"));
  for (const [name, send] of [["confirmation", confirm], ["24h reminder", remind]] as const) {
    it(`${name}: no sending from a client stamp without the phone-bound ledger`, async () => {
      const sent = await send(admin("absent"));
      expect(sent).toMatchObject({ ok: false, skipped: true, reason: "permission_read_failed" });
      expect(sentFrom()).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it(`${name}: the client's own Twilio-STOP stamp still refuses`, async () => {
      expect(await send(admin("absent"), { ...consented, sms_opted_out_at: STAMP, sms_opt_out_source: "twilio_stop" })).toMatchObject({ ok: false, skipped: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it(`${name}: without the ledger, a STOP elsewhere still suppresses and the missing permission prevents dispatch`, async () => {
      const db = admin("absent", { clients: [stampedElsewhere("twilio_stop")] });
      expect(await lookupPhoneWideSuppression(db.client, PHONE, { scope: "appointment" })).toEqual({ ok: true, suppressed: true });
      expect(await send(db)).toMatchObject({ ok: false, skipped: true, reason: "permission_read_failed" });
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it(`${name}: any other permission-read error still refuses`, async () => {
      for (const f of ["signature", "other", "timeout"] as const) {
        expect(await send(admin(f)), f).toMatchObject({ ok: false, skipped: true, reason: "permission_read_failed" });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});

describe("the consent write steps down to 0409's form only for a booking (0409 can only record source public_booking)", () => {
  const SIX_ARG_HINT = "Perhaps you meant to call the function public.record_sms_consent(p_agreed_phone, p_client_id, p_purposes, p_studio_id, p_wording_text, p_wording_version)";
  const between0409And0426 = () => {
    const calls: Array<Record<string, unknown>> = [];
    const client = {
      rpc(_fn: string, args: Record<string, unknown>) {
        calls.push(args);
        return Promise.resolve(
          "p_source" in args
            ? { data: null, error: { code: "PGRST202", message: "Could not find the function public.record_sms_consent(p_agreed_phone, p_client_id, p_purposes, p_source, p_studio_id, p_wording_text, p_wording_version) in the schema cache", hint: SIX_ARG_HINT } }
            : { data: 2, error: null },
        );
      },
    } as unknown as SupabaseClient;
    return { client, calls };
  };
  const input = { studioId: "s", clientId: "c", agreedPhone: "+16475550123", purposes: ["appointment_reminders"] as const, wordingText: "w", wordingVersion: "v" };
  it("a booking steps down and is recorded", async () => {
    const a = between0409And0426();
    expect(await recordSmsConsent(a.client, { ...input, source: "public_booking" })).toEqual({ ok: true, rows: 2 });
    expect(a.calls.map((c) => "p_source" in c)).toEqual([true, false]);
  });
  it("a practitioner-requested renewal never steps down, so it is never recorded as a booking: it fails closed", async () => {
    const a = between0409And0426();
    expect(await recordSmsConsent(a.client, { ...input, source: "practitioner_requested" })).toEqual({ ok: false, code: "PGRST202" });
    expect(a.calls.map((c) => "p_source" in c)).toEqual([true]);
  });
});
