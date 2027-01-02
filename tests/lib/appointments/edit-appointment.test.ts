import { describe, expect, it } from "vitest";
import {
  editChanges,
  editDurationOptions,
  editNotificationPlan,
  editRefusal,
  editSameDayCheckNeeded,
  editPractitionerReady,
  editServiceReady,
  editStart,
  repeatedHourOccurrence,
} from "@/lib/appointments/edit-appointment";
import { notesFingerprint } from "@/lib/appointments/notes-fingerprint";

const base = {
  startsAt: "2031-12-17T18:00:00.000Z",
  durationMinutes: 15,
  serviceId: "svc-15",
  practitionerId: "pr-1",
  notes: "Bring water",
};

describe("editChanges", () => {
  it("a 15-minute visit becoming a 30-minute one keeps its start and changes only the duration and service", () => {
    expect(editChanges(base, { ...base, durationMinutes: 30, serviceId: "svc-30" })).toEqual(["duration", "service"]);
  });
  it("reports every changed field in a fixed order", () => {
    expect(
      editChanges(base, {
        startsAt: "2031-12-18T18:00:00.000Z",
        durationMinutes: 30,
        serviceId: "svc-30",
        practitionerId: "pr-2",
        notes: "Other",
      }),
    ).toEqual(["time", "duration", "service", "practitioner", "notes"]);
  });
  it("treats blank and whitespace-only notes as no notes, and trims", () => {
    expect(editChanges({ ...base, notes: null }, { ...base, notes: "   " })).toEqual([]);
    expect(editChanges(base, { ...base, notes: "  Bring water  " })).toEqual([]);
  });
  it("compares instants, not strings", () => {
    expect(editChanges(base, { ...base, startsAt: "2031-12-17T18:00:00Z" })).toEqual([]);
  });
});

describe("editDurationOptions", () => {
  it("offers 15 to 360 minutes in steps of 15 to the owner", () => {
    const o = editDurationOptions({ current: 15, serviceDefault: 15, canOverride: true });
    expect(o[0]).toBe(15);
    expect(o[o.length - 1]).toBe(360);
    expect(o).toHaveLength(24);
  });
  it("keeps an off-step current length so the form can show it", () => {
    expect(editDurationOptions({ current: 20, serviceDefault: 30, canOverride: true })).toContain(20);
  });
  it("offers a practitioner only the current length and the service default", () => {
    expect(editDurationOptions({ current: 15, serviceDefault: 30, canOverride: false })).toEqual([15, 30]);
    expect(editDurationOptions({ current: 30, serviceDefault: 30, canOverride: false })).toEqual([30]);
  });
});

describe("editNotificationPlan", () => {
  it("a notes-only edit sends nothing", () => {
    expect(editNotificationPlan(["notes"], true)).toEqual({ kind: null, otherChanges: false });
  });
  it("a time change uses the existing move email", () => {
    expect(editNotificationPlan(["time"], false)).toEqual({ kind: "moved", otherChanges: false });
    expect(editNotificationPlan(["practitioner"], false)).toEqual({ kind: "reassigned", otherChanges: false });
    expect(editNotificationPlan(["time", "practitioner", "notes"], false)).toEqual({
      kind: "moved_and_reassigned",
      otherChanges: false,
    });
  });
  it("a duration or service change sends nothing while the studio notice is off", () => {
    expect(editNotificationPlan(["duration"], false)).toEqual({ kind: null, otherChanges: false });
    expect(editNotificationPlan(["duration", "service"], false)).toEqual({ kind: null, otherChanges: false });
  });
  it("a duration or service change sends one updated notice when the studio notice is on", () => {
    expect(editNotificationPlan(["duration"], true)).toEqual({ kind: "updated", otherChanges: false });
    expect(editNotificationPlan(["time", "duration"], true)).toEqual({ kind: "updated", otherChanges: false });
  });
  it("a time change with a length change and the notice off sends the move email without claiming nothing else changed", () => {
    expect(editNotificationPlan(["time", "duration"], false)).toEqual({ kind: "moved", otherChanges: true });
  });
});

describe("editSameDayCheckNeeded", () => {
  it("runs only when the studio-local date changes", () => {
    const tz = "America/Toronto";
    expect(editSameDayCheckNeeded("2031-12-17T18:00:00.000Z", "2031-12-17T20:00:00.000Z", tz)).toBe(false);
    expect(editSameDayCheckNeeded("2031-12-17T18:00:00.000Z", "2031-12-18T18:00:00.000Z", tz)).toBe(true);
    expect(editSameDayCheckNeeded("2031-12-17T18:00:00.000Z", "2031-12-18T03:00:00.000Z", tz)).toBe(false);
  });
});

describe("editRefusal", () => {
  it("maps every command refusal to plain copy with no internal code", () => {
    const results = [
      "stale_appointment",
      "appointment_not_found",
      "appointment_not_editable",
      "not_authorized",
      "invalid_time",
      "invalid_service",
      "invalid_duration",
      "invalid_practitioner",
      "not_eligible",
      "outside_availability",
      "practitioner_closed",
      "practitioner_off_day",
      "buffer_gap",
      "not_offered",
      "studio_blocked",
      "studio_closed",
      "studio_outside_hours",
      "buffer_conflict",
      "booking_paused",
      "notes_too_long",
      "no_change",
      "protected_linked_session",
      "protected_payment_state",
      "protected_settled",
      "protected_manual_fee",
      "protected_postcare_sent",
      "protected_postcare_in_flight",
      "protected_rescheduled",
      "something_new",
    ];
    for (const r of results) {
      const out = editRefusal(r);
      expect(out.error.length).toBeGreaterThan(10);
      expect(out.error).not.toMatch(/_/);
      expect(out.error).not.toContain("—");
    }
  });
  it("says only what is known: no blame for a stale form, and no claim that a fee was already charged", () => {
    expect(editRefusal("stale_appointment").error).not.toMatch(/someone else/i);
    expect(editRefusal("protected_manual_fee").error).not.toMatch(/was charged/i);
  });
  it("classifies refusals the dialog acts on", () => {
    expect(editRefusal("stale_appointment").code).toBe("stale");
    expect(editRefusal("buffer_conflict").code).toBe("conflict");
    expect(editRefusal("outside_availability").code).toBe("outside_availability");
    expect(editRefusal("buffer_gap").code).toBe("buffer_gap");
    expect(editRefusal("protected_linked_session").code).toBe("protected");
    expect(editRefusal("no_change").code).toBe("no_change");
  });
});

describe("notesFingerprint", () => {
  it("matches Postgres md5(coalesce(notes, ''))", () => {
    expect(notesFingerprint(null)).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(notesFingerprint("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(notesFingerprint("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(notesFingerprint("café")).toBe("07117fe4a1ebd544965dc19573183da2");
  });
});

describe("editStart", () => {
  const SECOND_0130 = "2027-11-07T06:30:00.000Z";
  const at = (localDate: string, localTime: string, occurrence: string | null = null) =>
    editStart({ originalStartsAt: SECOND_0130, localDate, localTime, timezone: "America/Toronto", timeFormat: "12h", occurrence });
  const iso = (r: ReturnType<typeof at>) => (r?.ok ? r.instant.toISOString() : (r?.reason ?? null));

  it("keeps the stored instant when the local date and time are unchanged", () => {
    expect(iso(at("2027-11-07", "01:30"))).toBe(SECOND_0130);
  });
  it("converts a changed local time from the studio time zone", () => {
    expect(iso(at("2027-11-07", "03:00"))).toBe("2027-11-07T08:00:00.000Z");
  });
  it("asks about a repeated time and honours the answer", () => {
    expect(iso(at("2027-11-07", "01:45"))).toBe("ambiguous");
    expect(iso(at("2027-11-07", "01:45", "first"))).toBe("2027-11-07T05:45:00.000Z");
    expect(iso(at("2027-11-07", "01:45", "second"))).toBe("2027-11-07T06:45:00.000Z");
    expect(iso(at("2027-11-07", "01:30", "first"))).toBe("2027-11-07T05:30:00.000Z");
  });
  it("refuses a skipped time and a date that does not exist", () => {
    expect(iso(at("2028-03-12", "02:30"))).toBe("skipped");
    expect(at("2027-02-30", "10:00")).toBeNull();
  });
  it("names which repeated hour an open time falls in", () => {
    expect(repeatedHourOccurrence(new Date("2027-11-07T05:30:00.000Z"), "America/Toronto")).toBe("first");
    expect(repeatedHourOccurrence(new Date(SECOND_0130), "America/Toronto")).toBe("second");
    expect(repeatedHourOccurrence(new Date("2027-11-07T15:00:00.000Z"), "America/Toronto")).toBeNull();
  });
});

describe("editServiceReady", () => {
  it("lets an appointment with no service keep none while its length is unchanged", () => {
    expect(editServiceReady({ originalServiceId: null, serviceId: "", originalDuration: 30, duration: 30 })).toBe(true);
  });
  it("asks for a service before the length of a service-less appointment changes", () => {
    expect(editServiceReady({ originalServiceId: null, serviceId: "", originalDuration: 30, duration: 45 })).toBe(false);
  });
  it("never lets a service be cleared", () => {
    expect(editServiceReady({ originalServiceId: "svc-15", serviceId: "", originalDuration: 15, duration: 15 })).toBe(false);
  });
  it("accepts any chosen service", () => {
    expect(editServiceReady({ originalServiceId: null, serviceId: "svc-15", originalDuration: 30, duration: 15 })).toBe(true);
  });
});

describe("editPractitionerReady", () => {
  it("lets an unassigned appointment stay unassigned when assignment is not required", () => {
    expect(editPractitionerReady({ originalPractitionerId: null, practitionerId: "", practitionerRequired: false })).toBe(true);
  });
  it("asks for a practitioner when capacity mode requires one", () => {
    expect(editPractitionerReady({ originalPractitionerId: null, practitionerId: "", practitionerRequired: true })).toBe(false);
  });
  it("never lets an assignment be cleared", () => {
    expect(editPractitionerReady({ originalPractitionerId: "pr-1", practitionerId: "", practitionerRequired: false })).toBe(false);
  });
  it("accepts any chosen practitioner", () => {
    expect(editPractitionerReady({ originalPractitionerId: null, practitionerId: "pr-1", practitionerRequired: true })).toBe(true);
  });
});
