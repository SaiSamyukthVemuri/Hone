import { describe, expect, it } from "vitest";
import { buildAppointmentMovedEmail } from "@/lib/email/notify-appointment-moved";

const base = {
  studioName: "Synthetic Studio",
  studioAddress: null,
  serviceName: "Electrolysis 30",
  startsAt: new Date("2031-12-17T18:00:00.000Z"),
  timezone: "America/Toronto",
  practitionerName: "Practitioner One",
  manageUrl: null,
  rescheduleUrl: null,
  bookingReference: "ABC123",
};

describe("appointment edit notices", () => {
  it("the updated notice names the new service, time and length in one message", () => {
    const m = buildAppointmentMovedEmail({ ...base, kind: "updated", durationMinutes: 30 });
    expect(m.subject).toContain("has been updated");
    expect(m.text).toContain("Electrolysis 30");
    expect(m.text).toContain("1:00 PM");
    expect(m.text).toContain("It lasts 30 minutes.");
    expect(m.text).not.toMatch(/cancel/i);
  });
  it("the move email still says nothing else changed for a plain move", () => {
    const m = buildAppointmentMovedEmail({ ...base, kind: "moved" });
    expect(m.text).toContain("Everything else stays the same.");
  });
  it("the move email drops that line when the length or service also changed", () => {
    const m = buildAppointmentMovedEmail({ ...base, kind: "moved", otherChanges: true });
    expect(m.text).not.toContain("Everything else stays the same.");
  });
  it("the new-practitioner email names the length instead of calling the time unchanged when the visit got longer", () => {
    const m = buildAppointmentMovedEmail({ ...base, kind: "reassigned", durationMinutes: 120, lengthChanged: true });
    for (const body of [m.text, m.html]) {
      expect(body).not.toContain("The time is unchanged.");
      expect(body).toContain("It lasts 120 minutes.");
    }
  });
  it("the new-practitioner email keeps its wording when the length stayed", () => {
    const m = buildAppointmentMovedEmail({ ...base, kind: "reassigned", durationMinutes: 30 });
    expect(m.text).toContain("will now be with Practitioner One. The time is unchanged.");
    expect(m.text).not.toContain("It lasts");
  });
});
