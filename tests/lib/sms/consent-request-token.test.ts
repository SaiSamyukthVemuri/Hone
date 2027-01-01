import { beforeEach, describe, expect, it } from "vitest";
import {
  generateSmsConsentRequestToken,
  SMS_CONSENT_REQUEST_TTL_DAYS,
  verifySmsConsentRequestToken,
} from "@/lib/sms/consent-request-token";
import { appointmentSmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { generateCancellationToken, verifyCancellationToken } from "@/lib/booking/tokens";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PHONE = "+16045550123";
const NOW = new Date("2026-12-06T12:00:00Z");
beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
});
const binding = {
  phoneE164: PHONE,
  sender: "+16045550100",
  email: "client@example.test",
  revision: "55555555-5555-4555-8555-555555555555",
  wording: appointmentSmsConsentText("Maple Studio"),
};
const make = (over: Partial<{ phoneE164: string; issuedAt: Date }> = {}) =>
  generateSmsConsentRequestToken({ studioId: STUDIO, clientId: CLIENT, requesterId: "44444444-4444-4444-8444-444444444444", issuedAt: NOW, ...binding, ...over });
describe("the consent-request link token", () => {
  it("round-trips studio, client and the phone it was sent for, and expires after the TTL", () => {
    const t = make();
    const v = verifySmsConsentRequestToken(t, NOW);
    expect(v).toMatchObject({ ok: true, studioId: STUDIO, clientId: CLIENT });
    if (!v.ok) throw new Error("unreachable");
    expect(v.matches(binding)).toBe(true);
    for (const change of [
      { phoneE164: "+16045550999" }, { sender: "+16045550999" }, { email: "changed@example.test" },
      { revision: CLIENT }, { wording: appointmentSmsConsentText("Other studio") },
      { wording: { ...binding.wording, version: "appointment_sms_consent_v2" } },
      { wording: { ...binding.wording, lines: ["New wording"] } },
      { wording: { ...binding.wording, terms: { href: "/changed", label: "Terms" } } },
    ]) expect(v.matches({ ...binding, ...change })).toBe(false);
    expect(SMS_CONSENT_REQUEST_TTL_DAYS).toBe(14);
    const justBefore = new Date(NOW.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000 - 1);
    expect(verifySmsConsentRequestToken(t, justBefore).ok).toBe(true);
    expect(verifySmsConsentRequestToken(t, new Date(NOW.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000))).toEqual({ ok: false, error: "expired" });
  });
  it("carries no contact information, sender, agreement wording or revision in the clear", () => {
    const payload = Buffer.from(make().split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    for (const value of ["6045550123", "6045550100", binding.email, binding.revision, "Maple Studio"]) expect(payload).not.toContain(value);
  });
  it("a tampered or foreign token is refused", () => {
    const t = make();
    const [p, s] = t.split(".");
    expect(verifySmsConsentRequestToken(`${p}.${s!.slice(0, -2)}aa`, NOW)).toEqual({ ok: false, error: "bad_signature" });
    expect(verifySmsConsentRequestToken("nonsense", NOW)).toEqual({ ok: false, error: "malformed" });
    process.env.APPOINTMENT_SIGNING_SECRET = "y".repeat(48);
    expect(verifySmsConsentRequestToken(t, NOW)).toEqual({ ok: false, error: "bad_signature" });
  });
  it("is domain-separated from the cancellation token in both directions", () => {
    const cancel = generateCancellationToken(CLIENT, new Date(NOW.getTime() + 86_400_000));
    expect(verifySmsConsentRequestToken(cancel, NOW).ok).toBe(false);
    expect(verifyCancellationToken(make()).ok).toBe(false);
  });
  it("without a signing secret nothing is issued or accepted", () => {
    delete process.env.APPOINTMENT_SIGNING_SECRET;
    expect(() => make()).toThrow();
    expect(verifySmsConsentRequestToken("a.b", NOW)).toEqual({ ok: false, error: "bad_signature" });
  });
});
