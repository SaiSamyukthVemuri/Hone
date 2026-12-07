import { expect } from "vitest";
import { buildClientConfirmationEmail } from "@/lib/email/templates/appointment";

// HON-48. Shared by the "a practitioner's email never reaches a client" tests.
// A practitioner's public display name can be blank, or can BE their email
// address (sign-up seeded display_name from the email when an invitation
// carried no name). Neither may put the address in front of a client.

export const PRACTITIONER_EMAIL = "private.practitioner@example.test";
export const CLIENT_FALLBACK = "your practitioner";

// The practitioner rows that previously leaked the address.
export const LEAKY_PRACTITIONERS = [
  ["blank", ""],
  ["whitespace", "   "],
  ["null", null],
  ["the practitioner's own email", PRACTITIONER_EMAIL],
  ["an email in mixed case", "Private.Practitioner@Example.TEST"],
] as const;

export const LEAKY_CALL_SITE = [
  ["blank", ""],
  ["null", null],
  ["an email in mixed case", "Private.Practitioner@Example.TEST"],
] as const;

// Render the real client confirmation with the name a call site passed on, so
// the assertion covers the subject, the text and the html a client receives.
export function renderClientConfirmation(practitionerName: string | null) {
  return buildClientConfirmationEmail({
    clientName: "Synthetic Client",
    studioName: "Synthetic Studio",
    studioAddress: null,
    studioEmail: "studio@example.test",
    practitionerName,
    serviceName: "Synthetic Service",
    durationMinutes: 60,
    startsAt: new Date("2099-01-01T15:00:00.000Z"),
    endsAt: new Date("2099-01-01T16:00:00.000Z"),
    timezone: "America/Toronto",
    cancellationUrl: null,
    rescheduleUrl: null,
    intakeUrl: null,
    preCareInstructions: null,
    treatmentTimeLine: null,
    bookingReference: "REF1",
  });
}

export function expectNoPractitionerEmail(rendered: { subject: string; text: string; html: string }) {
  for (const part of [rendered.subject, rendered.text, rendered.html]) {
    expect(part.toLowerCase()).not.toContain(PRACTITIONER_EMAIL);
    expect(part.toLowerCase()).not.toContain("private.practitioner@");
  }
}
