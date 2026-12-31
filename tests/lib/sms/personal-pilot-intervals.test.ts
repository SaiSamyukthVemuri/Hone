import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { checkAppointmentSmsPermission, recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { checkCurrentConsent } from "@/lib/sms/current-consent";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";

beforeEach(() => {
  vi.stubEnv("SMS_PHONE_HASH_KEYS", SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS);
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", SMS_HASH_TEST_ENV.SMS_PHONE_HASH_ACTIVE_KEY);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const scope = { studioId: "studio", phone: "+12125550142", appointmentId: "appointment" };
const categories = ["appointment_confirmations","appointment_reminders"] as const;
function client(version: string, withdrawn = false) {
  const fact = { phone: scope.phone, purposes: [...categories], unworded_consent: false, keywords: [], withdrawn };
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "sms_send_permission_facts") return { data: fact, error: null };
    if (fn !== "sms_client_consent_version" || args.p_studio_id !== scope.studioId ||
        args.p_phone !== scope.phone || args.p_appointment_id !== scope.appointmentId) throw new Error("Wrong consent scope");
    return { data: version, error: null };
  });
  const admin = { rpc } as unknown as SupabaseClient;
  return { admin, rpc, test: (smsType: SmsType) => checkAppointmentSmsPermission(admin, {
    ...scope, smsType, rowConsentAt: "2026-01-01T00:00:00.000Z", sender: "+18335550142",
  }) };
}

describe("the client's personal choices survive owner settings changes", () => {
  it.each([
    [1, true, false, false], [2, false, true, false], [3, true, true, false],
    [4, false, false, true], [5, true, false, true], [6, false, true, true], [7, true, true, true],
  ] as const)("rechecks all three types against %i even if the whole phone is eligible", async (mask, confirmation, day, hour) => {
    const { test, rpc } = client("appointment_sms_pilot_v1_" + mask);
    expect((await test("confirmation")).ok).toBe(confirmation);
    expect((await test("reminder_24h")).ok).toBe(day);
    expect((await test("reminder_2h")).ok).toBe(hour);
    expect(rpc.mock.calls.filter(([fn]) => fn === "sms_client_consent_version")).toHaveLength(3);
  });

  it.each(["v1_0","v1_8","v2_7","v1_07","v1_2_4","v1_","unknown"])("refuses a malformed or unreviewed variant %s", async (code) => {
    const { test } = client("appointment_sms_pilot_" + code);
    expect((await test("confirmation")).ok).toBe(false);
    expect((await test("reminder_2h")).ok).toBe(false);
  });

  it("does not confuse an unspecified or mismatched interval with consent", async () => {
    const { admin } = client("appointment_sms_pilot_v1_7");
    expect((await checkCurrentConsent(admin, scope, "appointment_reminders")).ok).toBe(false);
    expect((await checkCurrentConsent(admin, scope, "appointment_reminders","confirmation")).ok).toBe(false);
    expect((await checkCurrentConsent(admin, scope, "appointment_confirmations","reminder_24h")).ok).toBe(false);
  });

  it("keeps ordinary permission intact and phone-wide withdrawal stronger than every receipt", async () => {
    const ordinary = client("appointment_sms_consent_v4");
    const withdrawn = client("appointment_sms_pilot_v1_7", true);
    for (const kind of ["confirmation","reminder_24h","reminder_2h"] as const) {
      expect(await ordinary.test(kind)).toEqual({ ok: true });
      expect(await withdrawn.test(kind)).toEqual({ ok: false, reason: "stopped" });
    }
    expect(withdrawn.rpc.mock.calls.some(([fn]) => fn === "sms_client_consent_version")).toBe(false);
  });
});

describe("a pilot record is never written through an unscoped compatibility route", () => {
  const input = {
    studioId: scope.studioId, clientId: "synthetic", agreedPhone: scope.phone,
    purposes: ["appointment_reminders"] as const, wordingText: "Synthetic proof", wordingVersion: "appointment_sms_pilot_v1_2",
    source: "public_booking" as const,
  };

  it("refuses the old booking signature even if it would report success", async () => {
    const rpc = vi.fn(async (_: string, params: Record<string, unknown>) => "p_source" in params
      ? { data: null, error: { code: "PGRST202",
          message: "Could not find the function public.record_sms_consent(p_agreed_phone, p_client_id, p_purposes, p_source, p_studio_id, p_wording_text, p_wording_version) in the schema cache",
          hint: "Perhaps you meant to call the function public.record_sms_consent(p_agreed_phone, p_client_id, p_purposes, p_studio_id, p_wording_text, p_wording_version)" } }
      : { data: 1, error: null });
    expect(await recordSmsConsent({ rpc } as unknown as SupabaseClient, input)).toEqual({ ok: false, code: "PGRST202" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([null,0,2,"1"])("rejects a partial, expanded or unparseable count (%#)", async (data) => {
    const rpc = vi.fn(async () => ({ data, error: null }));
    expect((await recordSmsConsent({ rpc } as unknown as SupabaseClient, input)).ok).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("refuses incompatible categories before making a call", async () => {
    const rpc = vi.fn(async () => ({ data: 1, error: null }));
    const db = { rpc } as unknown as SupabaseClient;
    expect((await recordSmsConsent(db,{ ...input, purposes: ["appointment_confirmations"] })).ok).toBe(false);
    expect((await recordSmsConsent(db,{ ...input, purposes: categories })).ok).toBe(false);
    expect((await recordSmsConsent(db,{ ...input, wordingVersion: "appointment_sms_pilot_v3_2" })).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    expect(await recordSmsConsent(db,input)).toEqual({ ok: true, rows: 1 });
  });
});
