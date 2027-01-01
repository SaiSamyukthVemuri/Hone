import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import { pickerConsentFor } from "@/lib/sms/sender-picker-copy";
import { consentDisclosures, consentNotes, SETUP_CONSENT, SMS_TERMS_UPDATED, type SetupPath } from "@/lib/sms/setup-consent";
import { CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";
import { TURN_ON_TEXTS } from "@/lib/sms/shared-texting";

const RECORDED: Record<SetupPath, { version: string; clientsOptIn: string; second: string }> = {
  dedicated: { version: pickerConsentFor(false).version, clientsOptIn: pickerConsentFor(false).wording.clientsOptIn, second: pickerConsentFor(false).wording.testText },
  toll_free: { version: pickerConsentFor(true).version, clientsOptIn: pickerConsentFor(true).wording.clientsOptIn, second: pickerConsentFor(true).wording.testText },
};
const PATHS = Object.keys(RECORDED) as SetupPath[];

describe("HON-250: an owner consent's version names exactly one wording", () => {
  it("each path has its own version, new since the wording changed", () => {
    expect(PATHS.map((path) => RECORDED[path].version)).toEqual(["sms_sender_owner_consent_v10", "sms_sender_owner_consent_v12"]);
  });

  it.each(PATHS)("%s: the record is every word the owner was shown, within the writer's limit", (path) => {
    const { version, clientsOptIn, second } = RECORDED[path];
    expect(version).toMatch(/^sms_sender_owner_consent_v[0-9]{1,4}$/);
    const shown = [SETUP_CONSENT[path].clientsOptIn.statement, SETUP_CONSENT[path].second.statement, ...consentNotes(path), ...consentDisclosures(path)];
    for (const sentence of shown) expect(`${clientsOptIn} ${second}`).toContain(sentence);
    const words = `${clientsOptIn} ${second}`.replaceAll("Shown under Learn more: ", "").replaceAll("Shown under the boxes: ", "").replace(`(SMS Terms last updated ${SMS_TERMS_UPDATED}.) `, "");
    expect(words.length).toBe(shown.join(" ").length);
    for (const text of [clientsOptIn, second]) expect(text.length).toBeLessThanOrEqual(2000);
  });

  it.each(PATHS)("%s: each text is the ticked sentence first, then plainly what sat inside Learn more", (path) => {
    const parts = [[RECORDED[path].clientsOptIn, SETUP_CONSENT[path].clientsOptIn], [RECORDED[path].second, SETUP_CONSENT[path].second]] as const;
    for (const [text, { statement, more }] of parts) {
      const [ticked, behind, ...rest] = text.split(" Shown under Learn more: ");
      expect(ticked.startsWith(statement)).toBe(true);
      expect(behind).toBe(more.join(" "));
      expect(rest).toEqual([]);
    }
    expect(RECORDED.dedicated.second).toContain("may apply. Shown under the boxes: Client texts start once the phone carrier approves the number. Shown under Learn more:");
  });

  it.each(PATHS)("%s: no disclosure the owner used to agree to is lost", (path) => {
    const { clientsOptIn, second } = RECORDED[path];
    expect(clientsOptIn).toMatch(/Your studio is the sender/);
    expect(clientsOptIn).toMatch(/only text clients who agreed/);
    expect(clientsOptIn).toMatch(/booking form, your waitlist form, or a consent page you email them/);
    expect(clientsOptIn).toMatch(/never for marketing\..*only about appointments and your waitlist/);
    expect(`${clientsOptIn} ${second}`).toMatch(/replies STOP/);
    expect(`${clientsOptIn} ${second}`).toMatch(/HELP/);
    expect(`${clientsOptIn} ${second}`).not.toMatch(/twilio|A2P|campaign|carrier's API|—/i);
  });

  it.each(PATHS)("%s: the owner accepts the SMS Terms, and the record names the edition the page showed", (path) => {
    expect(SETUP_CONSENT[path].clientsOptIn.statement).toContain("I accept the SMS Terms.");
    expect(RECORDED[path].clientsOptIn).toContain(`(SMS Terms last updated ${SMS_TERMS_UPDATED}.)`);
  });

  it("records the limits for the new toll-free terms without promising email or automatic service", () => {
    expect(RECORDED.toll_free.second).toContain("Approval alone does not turn on texts.");
    expect(RECORDED.toll_free.second).toContain("The sponsored pilot covers only the appointment texts in your agreement.");
    expect(RECORDED.toll_free.second).not.toMatch(/still go out|automatically/i);
    expect(RECORDED.toll_free.clientsOptIn).toContain("client portal");
    expect(RECORDED.toll_free.version).not.toBe("sms_sender_owner_consent_v11");
  });

  it("the second statement says what is particular to each number", () => {
    expect(RECORDED.dedicated.second).toMatch(/one test text to my mobile.*Message and data rates may apply.*once the phone carrier approves.*must be your own/);
    expect(RECORDED.toll_free.second).toMatch(/No texts go to clients until the phone carrier approves.*no test text.*Your email settings stay the same/);
    expect(RECORDED.toll_free.second).not.toMatch(/shared/i);
  });

  it("the Canadian opening explains both switches without promising delivery by email", () => {
    const words = [...CANADIAN_OPENING.lines, CANADIAN_OPENING.agreement].join(" ");
    expect(CANADIAN_OPENING.version).toBe("shared_texting_agreement_v3");
    for (const said of [/booking confirmations and 24-hour reminders/, /email settings stay the same/,
      /names your studio/, /STOP to this number stops texts from every studio/, /separate personal choice/,
      /accept the SMS Terms/, /never for marketing/]) expect(words).toMatch(said);
    expect(words).toContain("last updated " + SMS_TERMS_UPDATED);
    expect(words).not.toMatch(/still go out|keeps getting email/i);
    expect(words.length).toBeLessThanOrEqual(2000);
  });

  it("retains the original v1 wording for historical agreements", () => {
    const words = [...TURN_ON_TEXTS.lines, TURN_ON_TEXTS.agreement].join(" ");
    expect(TURN_ON_TEXTS.version).toBe("shared_texting_agreement_v1");
    for (const said of [/Clients who agreed to texts/, /Everyone else keeps getting email/, /names your studio/, /STOP, texts from every studio on this number stop/, /accept the SMS Terms/, /never for marketing/]) expect(words).toMatch(said);
    expect(words).toContain(`last updated ${SMS_TERMS_UPDATED}`);
    expect(words).not.toMatch(/request|approv|review/i);
    expect(words.length).toBeLessThanOrEqual(2000);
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
      smsDisplayName: "Maple Studio",
      helpContact: "help@maple.example",
    });
    expect(out).toEqual({ ok: true, consentId: "c-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("record_studio_sms_sender_owner_consent");
    expect(calls[0].args).toMatchObject({
      p_consent_version: "sms_sender_owner_consent_v12",
      p_text_test_text: wording.testText,
      p_text_clients_opt_in: wording.clientsOptIn,
      p_action: "connect",
    });
  });
});
