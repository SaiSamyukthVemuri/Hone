import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SMS_HASH_TEST_ENV, SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { confirmPersonalRenewal, readPersonalRenewal } from "@/lib/sms/personal-renewal";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentText, appointmentSmsConsentWording, smsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { clientAppointmentText } from "@/lib/sms/client-sms-availability";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { CLIENT_ID, PHONE, REVISION, STUDIO } from "./consent-request-fixture";

const scope = { studioId: STUDIO.id, clientId: CLIENT_ID, phone: PHONE, email: " Client@example.test " };
const input = {
  ...scope,
  revision: REVISION,
  wordingText: appointmentSmsConsentWording(STUDIO.name),
  wordingVersion: APPOINTMENT_SMS_CONSENT_VERSION,
  source: "practitioner_requested" as const,
  sessionId: null,
};
const sessionId = "66666666-6666-4666-8666-666666666666";
function fixture(data: unknown, error: unknown = null) {
  const rpc = vi.fn(async () => ({ data, error }));
  const db = { rpc } as unknown as SupabaseClient;
  return { db, rpc };
}
beforeEach(() => {
  for (const [key, value] of Object.entries(SMS_HASH_TEST_ENV)) vi.stubEnv(key, value);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("the personal appointment renewal adapter", () => {
  it.each([[1, 1], [2, 1], [3, 2], [4, 1], [5, 2], [6, 1], [7, 2]])(
    "requires the exact receipt and category count for mask %i", async (mask, count) => {
      const pilot = clientAppointmentText(appointmentSmsConsentText(STUDIO.name), {
        confirmations: Boolean(mask & 1), reminder_24h: Boolean(mask & 2), reminder_2h: Boolean(mask & 4),
      }, STUDIO.name)!;
      const limited = { ...input, wordingVersion: `appointment_sms_pilot_v1_${mask}`, wordingText: smsConsentWording(pilot) };
      for (const request of [limited, { ...limited, sessionId, source: "client_portal" as const }]) {
        const { db, rpc } = fixture(count);
        expect(await confirmPersonalRenewal(db, request)).toBe(true);
        expect(rpc).toHaveBeenCalledExactlyOnceWith("renew_appointment_sms_consent", expect.objectContaining({
          p_source: request.source, p_wording_version: pilot.version, p_wording_text: limited.wordingText, p_session_id: request.sessionId,
        }));
        for (const mismatch of [0, 3 - count, 3, String(count), null]) {
          expect(await confirmPersonalRenewal(fixture(mismatch).db, request)).toBe(false);
        }
        for (const change of [
          { wordingText: input.wordingText }, { wordingText: limited.wordingText.slice(1) },
          { wordingText: limited.wordingText.replace(STUDIO.name, "Studio\nNew line") },
          { wordingVersion: "appointment_sms_pilot_v1_0" }, { wordingVersion: "appointment_sms_pilot_v1_8" },
          { wordingVersion: `appointment_sms_pilot_v1_${mask === 7 ? 1 : mask + 1}` },
        ]) {
          expect(await confirmPersonalRenewal(db, { ...request, ...change })).toBe(false);
        }
        expect(rpc).toHaveBeenCalledTimes(1);
      }
    },
  );
  it("uses the same complete phone hash set and trimmed case-preserving contact in both RPCs", async () => {
    vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }));
    const hashes = ledgerPhoneArgs(PHONE);
    if (!hashes.ok) throw new Error("Expected synthetic keyring");
    const args = {
      p_studio_id: STUDIO.id, p_client_id: CLIENT_ID, p_phone: PHONE, p_email: "Client@example.test",
      p_phone_hashes: hashes.args.p_phone_hashes, p_key_ids: ["k1", "k2"],
    };
    const { db, rpc } = fixture({ revision: REVISION });
    expect(await readPersonalRenewal(db, scope)).toEqual({ revision: REVISION });
    rpc.mockResolvedValueOnce({ data: 2, error: null });
    expect(await confirmPersonalRenewal(db, input)).toBe(true);
    expect(rpc.mock.calls).toEqual([
      ["sms_renewal_context", args],
      ["renew_appointment_sms_consent", { ...args, p_revision: REVISION, p_wording_text: input.wordingText, p_wording_version: input.wordingVersion,
        p_source: "practitioner_requested", p_session_id: null }],
    ]);
  });
  it("accepts a missing email only for the full portal session path", async () => {
    const { db, rpc } = fixture({ revision: REVISION });
    expect(await readPersonalRenewal(db, { ...scope, email: null })).toEqual({ revision: REVISION });
    expect(rpc).toHaveBeenCalledWith("sms_renewal_context", expect.objectContaining({ p_email: "" }));
    rpc.mockResolvedValueOnce({ data: 2, error: null });
    expect(await confirmPersonalRenewal(db, { ...input, email: null, source: "client_portal", sessionId })).toBe(true);
    expect(rpc).toHaveBeenCalledWith("renew_appointment_sms_consent", expect.objectContaining({ p_email: "", p_source: "client_portal", p_session_id: sessionId }));
  });
  it.each([
    { email: null }, { email: "  " }, { email: "a@example.test,b@example.test" }, { sessionId },
    { source: "client_portal" }, { source: "client_portal", sessionId: "unknown" }, { source: "booking" },
    { revision: "old" }, { wordingVersion: "appointment_sms_consent_v3" }, { wordingVersion: "waitlist_sms_reconsent_v4" },
    { wordingText: " " }, { wordingText: "invalid\0text" },
  ])("rejects an invalid confirmation before calling the writer %j", async (changes) => {
    const { db, rpc } = fixture(2);
    expect(await confirmPersonalRenewal(db, { ...input, ...changes } as Parameters<typeof confirmPersonalRenewal>[1])).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([{ phone: "604-555-0123" }, { phone: "+0123456789" }, { phone: "+16045550123 " }, { studioId: "" }, { clientId: "invalid" }])(
    "requires a canonical subject for read and write %j", async (changes) => {
      const { db, rpc } = fixture(2);
      expect(await readPersonalRenewal(db, { ...scope, ...changes })).toBeNull();
      expect(await confirmPersonalRenewal(db, { ...input, ...changes })).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
    },
  );
  it.each([[undefined, undefined], [undefined, "k1"], [SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS, undefined], ["{}", "k1"]])(
    "does not fall back to plaintext on missing or incomplete keyrings", async (keys, active) => {
      vi.stubEnv("SMS_PHONE_HASH_KEYS", keys);
      vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", active);
      const { db, rpc } = fixture(2);
      expect(await readPersonalRenewal(db, scope)).toBeNull();
      expect(await confirmPersonalRenewal(db, input)).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
    },
  );
  it.each([null, {}, { revision: "wrong" }, [{ revision: REVISION }], "yes"].map((data) => ({ data })))("hides requests on malformed context %j", async ({ data }) => {
    expect(await readPersonalRenewal(fixture(data).db, scope)).toBeNull();
  });
  it.each([0, 1, 3, "2", true, null])("refuses anything other than two committed purposes %j", async (data) => {
    expect(await confirmPersonalRenewal(fixture(data).db, input)).toBe(false);
  });
  it("refuses errors even with plausible data and never retries a failed write", async () => {
    const error = { code: "PGRST202" };
    expect(await readPersonalRenewal(fixture({ revision: REVISION }, error).db, scope)).toBeNull();
    expect(await confirmPersonalRenewal(fixture(2, error).db, input)).toBe(false);
    const { db, rpc } = fixture(null);
    rpc.mockRejectedValue(new Error("unavailable"));
    expect(await readPersonalRenewal(db, scope)).toBeNull();
    expect(await confirmPersonalRenewal(db, input)).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
