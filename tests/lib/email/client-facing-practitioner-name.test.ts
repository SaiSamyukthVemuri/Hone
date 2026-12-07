import { describe, expect, it } from "vitest";
import {
  CLIENT_FACING_PRACTITIONER_FALLBACK,
  clientFacingPractitionerName,
} from "@/lib/email/client-facing-practitioner-name";

// HON-48. The client-facing practitioner name: the display name, or exactly
// "your practitioner" (product decision, 5 Dec 2026). Never an email address.

describe("clientFacingPractitionerName", () => {
  it("the fallback copy is exactly 'your practitioner', lowercase because it always sits mid-sentence", () => {
    expect(CLIENT_FACING_PRACTITIONER_FALLBACK).toBe("your practitioner");
  });

  it("no practitioner at all is null, so each caller keeps its own copy", () => {
    expect(clientFacingPractitionerName(null)).toBeNull();
    expect(clientFacingPractitionerName(undefined)).toBeNull();
  });

  it("uses a set display name, trimmed", () => {
    expect(clientFacingPractitionerName({ display_name: "  Ana Ruiz ", email: "ana@example.test" })).toBe("Ana Ruiz");
  });

  it.each([
    ["blank", ""],
    ["whitespace", "  "],
    ["null", null],
    ["undefined", undefined],
    ["the practitioner's own email", "ana@example.test"],
    ["their email in another case", "ANA@Example.Test"],
    ["another email address", "someone@else.example"],
    ["a name wrapping the email", "Ana (ana@example.test)"],
  ])("display name %s gives the fallback, never the email", (_label, displayName) => {
    const out = clientFacingPractitionerName({ display_name: displayName, email: "ana@example.test" });
    expect(out).toBe("your practitioner");
  });

  it("an @ that is not an email address is still a name", () => {
    expect(clientFacingPractitionerName({ display_name: "Ana @ Willow", email: "ana@example.test" })).toBe("Ana @ Willow");
  });

  it("works when only the display name was read", () => {
    expect(clientFacingPractitionerName({ display_name: "ana@example.test" })).toBe("your practitioner");
    expect(clientFacingPractitionerName({ display_name: "Ana" })).toBe("Ana");
  });
});

// Sam, 5 Dec 2026: lowercase mid-sentence. Every client surface places the name
// after other words on its line ("with …", "Cancelled by: …", "contact …"), so
// the rendered copy never starts a sentence or a line with it.
describe("the fallback reads as part of the sentence it sits in", () => {
  const name = clientFacingPractitionerName({ display_name: "", email: "ana@example.test" })!;

  it("confirmation: 'with your practitioner at'", async () => {
    const { renderClientConfirmation } = await import("./practitioner-name-leak-helpers");
    const { text, html } = renderClientConfirmation(name);
    expect(text).toContain("with your practitioner at Synthetic Studio");
    expect(html).toContain("with your practitioner at");
    expect(text + html).not.toContain("Your practitioner");
  });

  it("appointment updated: 'will now be with your practitioner'", async () => {
    const { buildAppointmentMovedEmail } = await import("@/lib/email/notify-appointment-moved");
    const out = buildAppointmentMovedEmail({
      kind: "reassigned", studioName: "Synthetic Studio", serviceName: "Synthetic Service",
      startsAt: new Date("2031-03-04T20:45:00Z"), timezone: "America/Toronto", practitionerName: name,
      manageUrl: null, rescheduleUrl: null, bookingReference: "REF1",
    } as Parameters<typeof buildAppointmentMovedEmail>[0]);
    expect(out.text).toContain("will now be with your practitioner.");
    expect(out.text + out.html).not.toContain("Your practitioner");
  });

  it("cancellation: 'Cancelled by: your practitioner (Studio owner)'", async () => {
    const { cancellationActorSummary } = await import("@/lib/email/templates/appointment");
    expect(`Cancelled by: ${cancellationActorSummary(name, "owner")}`).toBe("Cancelled by: your practitioner (Studio owner)");
  });
});
