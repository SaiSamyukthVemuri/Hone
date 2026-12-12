import { describe, expect, it } from "vitest";
import { buildWaitlistInvitationEmail } from "@/lib/email/templates/waitlist-invitation";
import { buildNewClientWaitlistClientEmail } from "@/lib/email/templates/new-client-waitlist";
const LINK = "https://hone.test/waitlist-texts/abc.def";
const invitation = (textsReconsentUrl?: string | null) =>
  buildWaitlistInvitationEmail({
    studioName: "Glow Studio",
    invitationUrl: "https://hone.test/invitation/" + "t".repeat(43),
    expiresAtLabel: "Friday at 5:00 pm",
    invitationReference: "REF-1",
    textsReconsentUrl,
  });
const join = (textsReconsentUrl?: string | null) =>
  buildNewClientWaitlistClientEmail({ studioName: "Glow Studio", name: "Ada", joinReference: null, textsReconsentUrl });
describe("the re-consent line in the waitlist emails", () => {
  for (const [label, build] of [["invitation", invitation], ["join acknowledgement", join]] as const) {
    it(`${label}: with a link, the text and the HTML carry it and the neutral line`, () => {
      const e = build(LINK);
      for (const part of [e.text, e.html]) {
        expect(part).toContain(LINK);
        expect(part).toContain("To choose how Glow Studio reaches you about its waitlist, by text or by email only");
        expect(part).not.toMatch(/\bSTOP\b|opted out|unsubscribed|\+1\d{10}|ending in/);
      }
    });
    it(`${label}: without a link, the email is exactly as before`, () => {
      expect(build(null)).toEqual(build(undefined));
      expect(build(null).text).not.toContain("by email only");
    });
  }
});
