import { describe, expect, it } from "vitest";
import {
  parseSmsPermissionFacts,
  RENEWAL_REQUIRED_VERSIONS,
  smsSendVerdict,
  type SmsPermissionFacts,
} from "@/lib/sms/consent-ledger";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_V2 } from "@/lib/sms/appointment-sms-copy";
const A = "+16045550100";
const raw = (version: string | undefined, over: Record<string, unknown> = {}) => ({
  phone: "+16475551234",
  purposes: ["appointment_reminders"],
  consents: [{ purpose: "appointment_reminders", last_at: "2026-12-01T10:00:00Z", last_verified_at: null, ...(version === undefined ? {} : { last_version: version }) }],
  unworded_consent: false,
  keywords: [],
  ...over,
});
const verdict = (f: SmsPermissionFacts | null) => smsSendVerdict(f!, { purpose: "appointment_reminders", sender: A });
describe("renewal of consent given under earlier wording", () => {
  it("no version needs renewal: v2 was only #1941's booking form, and those consents stay valid", () => {
    expect(RENEWAL_REQUIRED_VERSIONS).toEqual([]);
    expect(RENEWAL_REQUIRED_VERSIONS).not.toContain(APPOINTMENT_SMS_CONSENT_VERSION_V2);
    expect(RENEWAL_REQUIRED_VERSIONS).not.toContain(APPOINTMENT_SMS_CONSENT_VERSION);
  });
  it("the parser reads last_version per purpose", () => {
    expect(parseSmsPermissionFacts(raw("appointment_sms_consent_v2"))?.consentVersion).toEqual({ appointment_reminders: "appointment_sms_consent_v2" });
    expect(parseSmsPermissionFacts(raw("appointment_sms_consent_v2", {}))).not.toBeNull();
    expect(parseSmsPermissionFacts(raw(42 as unknown as string)), "a non-string version is malformed").toBeNull();
  });
  it("a latest consent under v2 or v3 sends", () => {
    expect(verdict(parseSmsPermissionFacts(raw("appointment_sms_consent_v2")))).toEqual({ ok: true });
    expect(verdict(parseSmsPermissionFacts(raw("appointment_sms_consent_v3")))).toEqual({ ok: true });
  });
  it("a facts payload without last_version (a reader older than 0426) is no renewal decision: it sends", () => {
    expect(verdict(parseSmsPermissionFacts(raw(undefined)))).toEqual({ ok: true });
  });
  it("a STOP still outranks renewal", () => {
    const f = parseSmsPermissionFacts(raw("appointment_sms_consent_v2", { keywords: [{ sender: A, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null }] }));
    expect(verdict(f)).toEqual({ ok: false, reason: "stopped" });
  });

});
