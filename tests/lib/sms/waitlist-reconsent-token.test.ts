import { beforeEach, describe, expect, it } from "vitest";
import {
  generateWaitlistReconsentToken,
  signWaitlistReconsentSender,
  verifyWaitlistReconsentToken,
  WAITLIST_RECONSENT_TTL_DAYS,
} from "@/lib/sms/waitlist-reconsent-token";
import { appointmentSmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { generateSmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-06T12:00:00Z");
const mint = (over: Partial<{ phoneE164: string; issuedAt: Date }> = {}) =>
  generateWaitlistReconsentToken({ studioId: STUDIO, entryId: ENTRY, phoneE164: "+16045550199", issuedAt: NOW, ...over });
beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  Object.assign(process.env, SMS_HASH_TEST_ENV);
});
describe("the waitlist re-consent token", () => {
  it("round-trips the studio and entry, matches only the bound number, and carries no number", () => {
    const t = mint();
    expect(t).not.toMatch(/6045550199|0199/);
    expect(Buffer.from(t.split(".")[0], "base64url").toString("utf8")).not.toMatch(/0199/);
    const v = verifyWaitlistReconsentToken(t, NOW);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect([v.studioId, v.entryId]).toEqual([STUDIO, ENTRY]);
    expect(v.phoneMatches("+16045550199")).toBe(true);
    expect(v.phoneMatches("+16045550100")).toBe(false);
    expect(v.nonceHash).toHaveLength(32);
  });
  it("two links for the same entry are spent separately", () => {
    const a = verifyWaitlistReconsentToken(mint(), NOW);
    const b = verifyWaitlistReconsentToken(mint(), NOW);
    expect(a.ok && b.ok && a.nonceHash.equals(b.nonceHash)).toBe(false);
  });
  it("a sender proof authenticates the exact rendered number and wording version for its link", () => {
    const t = mint();
    const shown = "(604) 555-0142";
    const version = "waitlist_sms_reconsent_v4";
    const proof = signWaitlistReconsentSender(t, shown, version);
    const verified = verifyWaitlistReconsentToken(t, NOW);
    if (!verified.ok) throw new Error("Expected valid link");
    expect(verified.senderProofMatches(shown, version, proof)).toBe(true);
    expect(verified.senderProofMatches("+16045550142", version, proof)).toBe(false);
    expect(verified.senderProofMatches("(604) 555-0143", version, proof)).toBe(false);
    expect(verified.senderProofMatches(shown, "old-version", proof)).toBe(false);
    expect(verified.senderProofMatches(shown, version, "invalid")).toBe(false);
  });
  it("expires after the TTL, and a tampered, foreign or malformed token never verifies", () => {
    const t = mint();
    expect(verifyWaitlistReconsentToken(t, new Date(NOW.getTime() + WAITLIST_RECONSENT_TTL_DAYS * 86_400_000 + 1000)).ok).toBe(false);
    const [p, s] = t.split(".");
    const changedSignature = s.slice(0, -1) + (s.endsWith("A") ? "Q" : "A");
    expect(changedSignature).not.toBe(s);
    expect(verifyWaitlistReconsentToken(`${p}.${changedSignature}`, NOW)).toEqual({ ok: false, error: "bad_signature" });
    expect(verifyWaitlistReconsentToken(`${p}x.${s}`, NOW).ok).toBe(false);
    for (const junk of ["", ".", "a.b.c", "nonsense"]) expect(verifyWaitlistReconsentToken(junk, NOW).ok).toBe(false);
    const renewal = generateSmsConsentRequestToken({
      studioId: STUDIO, clientId: ENTRY, phoneE164: "+16045550199", issuedAt: NOW,
      revision: ENTRY, requesterId: STUDIO, email: "fiction@example.test", sender: "+16045550100", wording: appointmentSmsConsentText("Example"),
    });
    expect(verifyWaitlistReconsentToken(renewal, NOW).ok).toBe(false);
  });
});
