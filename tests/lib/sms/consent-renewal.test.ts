import { describe, expect, it } from "vitest";
import {
  parseSmsPermissionFacts,
  RENEWAL_REQUIRED_VERSIONS,
  smsSendVerdict,
  type SmsPermissionFacts,
} from "@/lib/sms/consent-ledger";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_V2 } from "@/lib/sms/appointment-sms-copy";

// HON-93 (OPS decision, 6 Dec 2026): a consent whose LATEST wording named Hone as the sender (v2) is kept exactly as given, and texts on it
// pause until the client agrees to the current wording themselves. Fail safe: v2 is in the list by default. A STOP still outranks it.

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

describe("renewal of consent given under wording that named Hone as the sender", () => {
  it("v2 is in the renewal list by default; v3 (current) is not", () => {
    expect(RENEWAL_REQUIRED_VERSIONS).toContain(APPOINTMENT_SMS_CONSENT_VERSION_V2);
    expect(RENEWAL_REQUIRED_VERSIONS).not.toContain(APPOINTMENT_SMS_CONSENT_VERSION);
  });
  it("the parser reads last_version per purpose", () => {
    expect(parseSmsPermissionFacts(raw("appointment_sms_consent_v2"))?.consentVersion).toEqual({ appointment_reminders: "appointment_sms_consent_v2" });
    expect(parseSmsPermissionFacts(raw("appointment_sms_consent_v2", {}))).not.toBeNull();
    expect(parseSmsPermissionFacts(raw(42 as unknown as string)), "a non-string version is malformed").toBeNull();
  });
  it("a latest consent under v2 pauses with needs_renewed_consent; under v3 it sends", () => {
    expect(verdict(parseSmsPermissionFacts(raw("appointment_sms_consent_v2")))).toEqual({ ok: false, reason: "needs_renewed_consent" });
    expect(verdict(parseSmsPermissionFacts(raw("appointment_sms_consent_v3")))).toEqual({ ok: true });
  });
  it("a facts payload without last_version (a reader older than 0426) fails closed for renewal", () => {
    expect(verdict(parseSmsPermissionFacts(raw(undefined)))).toEqual({ ok: false, reason: "needs_renewed_consent" });
  });
  it("a STOP still outranks renewal", () => {
    const f = parseSmsPermissionFacts(raw("appointment_sms_consent_v2", { keywords: [{ sender: A, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null }] }));
    expect(verdict(f)).toEqual({ ok: false, reason: "stopped" });
  });
  it("the legacy grace never sends a v2 consent (it covers only row-only consent)", () => {
    const f = parseSmsPermissionFacts(raw("appointment_sms_consent_v2"));
    expect(smsSendVerdict(f!, { purpose: "appointment_reminders", sender: A, legacyGrace: true })).toEqual({ ok: false, reason: "needs_renewed_consent" });
  });
});
