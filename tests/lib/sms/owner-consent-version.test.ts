import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import {
  PICKER_CONSENT_VERSION,
  PICKER_CONSENT_VERSION_TOLL_FREE,
  PICKER_CONSENT_WORDING,
  PICKER_CONSENT_WORDING_TOLL_FREE,
  pickerConsentFor,
} from "@/lib/sms/sender-picker-copy";

describe("HON-250: an owner consent's version names exactly one wording", () => {
  it("v2 is the local number's test-text wording and v5 the toll-free wording; the versions and first statements differ", () => {
    expect(pickerConsentFor(false)).toEqual({ version: PICKER_CONSENT_VERSION, wording: PICKER_CONSENT_WORDING });
    expect(pickerConsentFor(true)).toEqual({ version: PICKER_CONSENT_VERSION_TOLL_FREE, wording: PICKER_CONSENT_WORDING_TOLL_FREE });
    expect(PICKER_CONSENT_VERSION).toBe("sms_sender_owner_consent_v2");
    expect(PICKER_CONSENT_VERSION_TOLL_FREE).toBe("sms_sender_owner_consent_v5");
    expect(PICKER_CONSENT_WORDING_TOLL_FREE.testText).not.toMatch(/shared number/i);
    expect(PICKER_CONSENT_WORDING_TOLL_FREE.testText).not.toBe(PICKER_CONSENT_WORDING.testText);
    expect(PICKER_CONSENT_WORDING_TOLL_FREE.clientsOptIn).toBe(PICKER_CONSENT_WORDING.clientsOptIn);
    for (const v of [PICKER_CONSENT_VERSION, PICKER_CONSENT_VERSION_TOLL_FREE]) {
      expect(v).toMatch(/^sms_sender_owner_consent_v[0-9]{1,4}$/);
    }
  });

  it("the recorder sends a toll-free consent's version and exact wording to the database writer unchanged", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const admin = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return { data: [{ result: "recorded", consent_id: "c-1" }], error: null };
      },
    } as unknown as SupabaseClient;
    const { version, wording } = pickerConsentFor(true);
    const out = await createOwnerConsentRecorder(admin).record({
      studioId: "s-1",
      ownerUserId: "u-1",
      version,
      text: wording,
      acceptedTestText: true,
      acceptedClientsOptIn: true,
      action: "connect",
      smsDisplayName: "Willow Studio",
      helpContact: "help@willow.example",
    });
    expect(out).toEqual({ ok: true, consentId: "c-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("record_studio_sms_sender_owner_consent");
    expect(calls[0].args).toMatchObject({
      p_consent_version: "sms_sender_owner_consent_v5",
      p_text_test_text: PICKER_CONSENT_WORDING_TOLL_FREE.testText,
      p_text_clients_opt_in: PICKER_CONSENT_WORDING_TOLL_FREE.clientsOptIn,
      p_action: "connect",
    });
  });
});
