import { describe, expect, it } from "vitest";
import { buildClientConfirmationEmail } from "@/lib/email/templates/appointment";
import { PORTAL_SIGN_IN_LINK_TTL } from "@/lib/email/templates/portal-magic-link";

const PORTAL = "https://hone.care/portal/login?studio=willow";
const ACCESS =
  `To sign in, enter the email address this message was sent to. We will send you a secure one-time link that expires in ${PORTAL_SIGN_IN_LINK_TTL}.`;
const base = {
  clientName: "Synthetic Client",
  studioName: "Willow",
  studioAddress: "1 Synthetic Way",
  studioEmail: "owner@example.com",
  practitionerName: "Chloe",
  serviceName: "Electrolysis",
  durationMinutes: 45,
  startsAt: new Date("2026-06-03T18:30:00Z"),
  endsAt: new Date("2026-06-03T19:15:00Z"),
  timezone: "America/Toronto",
  cancellationUrl: "https://hone.care/cancel/APPTTOK",
  rescheduleUrl: "https://hone.care/reschedule/APPTTOK",
  intakeUrl: "https://hone.care/intake/INTAKETOK",
  portalLoginUrl: PORTAL,
  preCareInstructions: null,
  treatmentTimeLine: null,
  bookingReference: "K3M9QX",
};

function buttonHref(html: string, label: string): string | null {
  const m = html.match(new RegExp(`<a href="([^"]+)" style="display:inline-block;[^"]*">\\s*${label}\\s*</a>`));
  return m ? m[1] : null;
}

describe("booking confirmation: details, a prominent portal link and plain access instructions", () => {
  for (const returningClientMatch of [false, true]) {
    const label = returningClientMatch ? "Sign in to your client portal" : "Open your client portal";
    describe(returningClientMatch ? "first visit with an existing client's email" : "every other booking", () => {
      const email = buildClientConfirmationEmail({ ...base, returningClientMatch });

      it("carries the date, time, service, practitioner and studio", () => {
        expect(email.subject).toContain("Willow");
        for (const body of [email.html, email.text]) {
          expect(body).toContain("Wednesday, June 3, 2026");
          expect(body).toContain("2:30 PM to 3:15 PM (America/Toronto)");
          expect(body).toContain("Electrolysis");
          expect(body).toContain("Chloe");
          expect(body).toContain("Willow");
          expect(body).toContain("1 Synthetic Way");
        }
      });

      it("shows the portal as a button, ahead of the intake and manage links", () => {
        expect(buttonHref(email.html, label)).toBe(PORTAL);
        const portalAt = email.html.indexOf(label);
        expect(portalAt).toBeLessThan(email.html.indexOf("Complete intake form"));
        expect(portalAt).toBeLessThan(email.html.indexOf(">Reschedule<"));
        expect(email.text.indexOf(PORTAL)).toBeLessThan(email.text.indexOf("Reschedule:"));
      });

      it("says how to get in", () => {
        expect(email.html).toContain(ACCESS);
        expect(email.text).toContain(`${PORTAL}\n${ACCESS}`);
      });
    });
  }

  it("fills the intake button and outlines the portal one, which is filled when there is no form", () => {
    const filled = (html: string) => [...html.matchAll(/background:#0A0A0A;[^>]*>\s*([^<]+?)\s*<\/a>/g)].map((m) => m[1]);
    expect(filled(buildClientConfirmationEmail({ ...base, returningClientMatch: false }).html)).toEqual(["Complete intake form", "Reschedule"]);
    expect(filled(buildClientConfirmationEmail({ ...base, intakeUrl: null, returningClientMatch: false }).html)).toEqual(["Open your client portal", "Reschedule"]);
  });

  it("gives no portal button or access instructions when the studio has no portal", () => {
    for (const returningClientMatch of [false, true]) {
      const { html, text } = buildClientConfirmationEmail({ ...base, portalLoginUrl: null, returningClientMatch });
      expect(html + text).not.toContain("client portal");
      expect(html + text).not.toContain("To sign in");
      expect(html).toContain("Wednesday, June 3, 2026");
    }
  });
});
