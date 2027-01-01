import { describe, expect, it } from "vitest";
import { readClientTextConsentState } from "@/lib/sms/client-consent-state";
import { parseSmsPermissionFacts, smsSendVerdict, type SmsPermissionFacts } from "@/lib/sms/consent-ledger";

const A = "+16045550100";
const PHONE = "+16045550123";
const V2 = "appointment_sms_consent_v2";
const consent = (purpose: string, extra: Record<string, unknown>) => ({
  purpose,
  last_at: "2026-12-12T10:00:00Z",
  last_verified_at: null,
  verified_after_unknown_stop: false,
  verified_after_row_stamp: false,
  ...extra,
});
const before0426 = {
  phone: PHONE,
  phone_hash: null,
  hash_key_id: null,
  keyring_gap: false,
  stamp_explained: false,
  purposes: ["appointment_confirmations", "appointment_reminders"],
  consents: [consent("appointment_confirmations", {}), consent("appointment_reminders", {})],
  unworded_consent: true,
  keywords: [],
};
const after0426 = {
  ...before0426,
  consents: [consent("appointment_confirmations", { last_version: V2 }), consent("appointment_reminders", { last_version: V2 })],
};
const deps = (facts: SmsPermissionFacts) => ({
  sender: (async () => ({ ok: true, messagingServiceSid: "MG1", senderE164: A })) as never,
  facts: (async () => ({ ok: true, facts })) as never,
});

describe("consent booked on #1941's form stays valid across #1997", () => {
  for (const [label, raw] of [
    ["#1997 deployed before 0426 applies", before0426],
    ["0426 applied and #1997 deployed", after0426],
  ] as const) {
    it(`${label}: sendable for every purpose, and the chart shows no renewal prompt`, async () => {
      const facts = parseSmsPermissionFacts(raw);
      expect(facts).not.toBeNull();
      for (const purpose of ["appointment_confirmations", "appointment_reminders"] as const) {
        expect(smsSendVerdict(facts!, { purpose, sender: A }), purpose).toEqual({ ok: true });
      }
      expect(await readClientTextConsentState({} as never, "s", { phone: "(604) 555-0123", sms_consent_at: "2026-12-12T10:00:00Z" }, deps(facts!))).toBeNull();
    });
  }

  it("a STOP still outranks the transition consent", () => {
    const facts = parseSmsPermissionFacts({ ...after0426, keywords: [{ sender: A, last_stop_at: "2026-12-12T11:00:00Z", last_start_at: null }] });
    expect(smsSendVerdict(facts!, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
  });
});
