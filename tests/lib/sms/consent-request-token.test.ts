import { beforeEach, describe, expect, it } from "vitest";
import {
  generateSmsConsentRequestToken,
  SMS_CONSENT_REQUEST_TTL_DAYS,
  verifySmsConsentRequestToken,
} from "@/lib/sms/consent-request-token";
import { generateCancellationToken, verifyCancellationToken } from "@/lib/booking/tokens";

// HON-93: the link a practitioner sends so a client can agree to the current text wording THEMSELVES. Signed (the /manage HMAC approach,
// domain-separated so it can never pass as a cancellation token or the reverse), expiring, and bound to the studio, the client and the
// phone number on file when it was sent.

const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PHONE = "+16045550123";
const NOW = new Date("2026-12-06T12:00:00Z");

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
});

const make = (over: Partial<{ phoneE164: string; issuedAt: Date }> = {}) =>
  generateSmsConsentRequestToken({ studioId: STUDIO, clientId: CLIENT, phoneE164: PHONE, issuedAt: NOW, ...over });

describe("the consent-request link token", () => {
  it("round-trips studio, client and the phone it was sent for, and expires after the TTL", () => {
    const t = make();
    const v = verifySmsConsentRequestToken(t, NOW);
    expect(v).toMatchObject({ ok: true, studioId: STUDIO, clientId: CLIENT });
    if (!v.ok) throw new Error("unreachable");
    expect(v.phoneMatches(PHONE)).toBe(true);
    expect(v.phoneMatches("+16045550999")).toBe(false);
    expect(SMS_CONSENT_REQUEST_TTL_DAYS).toBe(14);
    const justBefore = new Date(NOW.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000 - 1);
    expect(verifySmsConsentRequestToken(t, justBefore).ok).toBe(true);
    expect(verifySmsConsentRequestToken(t, new Date(NOW.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000))).toEqual({ ok: false, error: "expired" });
  });
  it("carries no phone number in the clear", () => {
    const payload = Buffer.from(make().split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    expect(payload).not.toContain("6045550123");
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
