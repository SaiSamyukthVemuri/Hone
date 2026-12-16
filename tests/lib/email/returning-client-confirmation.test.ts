import { describe, expect, it } from "vitest";
import { buildClientConfirmationEmail } from "@/lib/email/templates/appointment";

const PORTAL = "https://hone.care/portal/login?studio=willow";
const base = {
  clientName: "Synthetic Client",
  studioName: "Willow",
  studioAddress: null,
  studioEmail: "owner@example.com",
  practitionerName: null,
  serviceName: "Electrolysis",
  durationMinutes: 45,
  startsAt: new Date("2026-06-03T18:30:00Z"),
  endsAt: new Date("2026-06-03T19:15:00Z"),
  timezone: "America/Toronto",
  cancellationUrl: null,
  rescheduleUrl: null,
  intakeUrl: null,
  portalLoginUrl: PORTAL,
  preCareInstructions: null,
  treatmentTimeLine: null,
  bookingReference: "K3M9QX",
};

describe("confirmation for a first visit booked with an existing client's email", () => {
  it("tells the address owner that signing in moves the visit to their account", () => {
    const { html, text } = buildClientConfirmationEmail({ ...base, returningClientMatch: true });
    expect(text).toContain(`Already a client of Willow? Sign in to your client portal with this email and this visit moves to your account:\n${PORTAL}`);
    expect(html).toContain("Already a client of Willow? Sign in to your client portal with this email and this visit moves to your account.");
    expect(html).toMatch(/<a href="https:\/\/hone\.care\/portal\/login\?studio=willow"[^>]*>\s*Sign in to your client portal\s*<\/a>/);
    expect(text).not.toContain("View your forms, appointments, and care instructions");
  });

  it("keeps the usual portal line for every other booking", () => {
    for (const extra of [{}, { returningClientMatch: false }]) {
      const { html, text } = buildClientConfirmationEmail({ ...base, ...extra });
      expect(text).toContain("View your forms, appointments, and care instructions in your secure client portal");
      expect(html).not.toContain("Already a client of");
    }
  });

  it("says nothing about linking when the studio has no portal link", () => {
    const { html, text } = buildClientConfirmationEmail({ ...base, portalLoginUrl: null, returningClientMatch: true });
    expect(html + text).not.toContain("Already a client of");
  });
});
