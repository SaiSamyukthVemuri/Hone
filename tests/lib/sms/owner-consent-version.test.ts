import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import { pickerConsentFor } from "@/lib/sms/sender-picker-copy";
import { consentDisclosures, SETUP_CONSENT, type SetupPath } from "@/lib/sms/setup-consent";
import { SHARED_NUMBER_CONSENT_VERSION, SHARED_NUMBER_CONSENT_WORDING } from "@/lib/sms/shared-number-setup";

const RECORDED: Record<SetupPath, { version: string; clientsOptIn: string; second: string }> = {
  shared: { version: SHARED_NUMBER_CONSENT_VERSION, clientsOptIn: SHARED_NUMBER_CONSENT_WORDING.clientsOptIn, second: SHARED_NUMBER_CONSENT_WORDING.sharedNumber },
  dedicated: { version: pickerConsentFor(false).version, clientsOptIn: pickerConsentFor(false).wording.clientsOptIn, second: pickerConsentFor(false).wording.testText },
  toll_free: { version: pickerConsentFor(true).version, clientsOptIn: pickerConsentFor(true).wording.clientsOptIn, second: pickerConsentFor(true).wording.testText },
};
const PATHS = Object.keys(RECORDED) as SetupPath[];

describe("HON-250: an owner consent's version names exactly one wording", () => {
  it("each path has its own version, new since the wording changed", () => {
    expect(PATHS.map((path) => RECORDED[path].version)).toEqual(["sms_sender_owner_consent_v6", "sms_sender_owner_consent_v7", "sms_sender_owner_consent_v8"]);
  });

  it.each(PATHS)("%s: the record is every word the owner was shown, within the writer's limit", (path) => {
    const { version, clientsOptIn, second } = RECORDED[path];
    expect(version).toMatch(/^sms_sender_owner_consent_v[0-9]{1,4}$/);
    const shown = [SETUP_CONSENT[path].clientsOptIn.statement, SETUP_CONSENT[path].second.statement, ...consentDisclosures(path)];
    for (const sentence of shown) expect(`${clientsOptIn} ${second}`).toContain(sentence);
    expect(`${clientsOptIn} ${second}`.length).toBe(shown.join(" ").length);
    for (const text of [clientsOptIn, second]) expect(text.length).toBeLessThanOrEqual(2000);
  });

  it.each(PATHS)("%s: no disclosure the owner used to agree to is lost", (path) => {
    const { clientsOptIn, second } = RECORDED[path];
    expect(clientsOptIn).toMatch(/Your studio is the sender/);
    expect(clientsOptIn).toMatch(/only text clients who agreed/);
    expect(clientsOptIn).toMatch(/booking form.*waitlist form.*consent given outside Hone/);
    expect(clientsOptIn).toMatch(/appointments and your waitlist, never marketing/);
    expect(`${clientsOptIn} ${second}`).toMatch(/replies STOP/);
    expect(`${clientsOptIn} ${second}`).toMatch(/HELP/);
    expect(`${clientsOptIn} ${second}`).not.toMatch(/twilio|A2P|campaign|carrier's API|—/i);
  });

  it("the second statement says what is particular to each number", () => {
    expect(RECORDED.shared.second).toMatch(/shared.*every studio using it.*Canadian mobiles only.*Hone reviews your request before any text goes out, and sends no test text/);
    expect(RECORDED.dedicated.second).toMatch(/one test text to my mobile.*Message and data rates may apply.*must be your own.*once the phone carrier approves/);
    expect(RECORDED.toll_free.second).toMatch(/No texts go to clients until the phone carrier approves.*no test text.*still go out by email/);
    expect(RECORDED.toll_free.second).not.toMatch(/shared/i);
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
      p_consent_version: "sms_sender_owner_consent_v8",
      p_text_test_text: wording.testText,
      p_text_clients_opt_in: wording.clientsOptIn,
      p_action: "connect",
    });
  });
});
