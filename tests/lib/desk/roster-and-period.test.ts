import { describe, expect, it } from "vitest";
import { deskDateLabel, deskDays, deskRoster, shiftDeskDate } from "@/app/(desk)/desk/desk-period";
import type { DeskScheduleRow } from "@/lib/desk/read";

describe("front desk dates", () => {
  it("shows the full Sunday to Saturday week across New Year", () => {
    expect(deskDays("2026-01-01", "week")).toEqual([
      "2025-12-28", "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03",
    ]);
  });

  it("keeps leap day in the six-week February grid", () => {
    const days = deskDays("2024-02-13", "month");
    expect(days).toHaveLength(42);
    expect(days[32]).toBe("2024-02-29");
  });

  it("moves from January 31 to February without skipping the short month", () => {
    expect(shiftDeskDate("2026-01-31", "month", 1)).toBe("2026-02-01");
  });

  it("moves back one week across the spring clock change", () => {
    expect(shiftDeskDate("2026-03-10", "week", -1)).toBe("2026-03-03");
  });

  it("keeps the date label on December 31 even with a UTC+14 formatting option", () => {
    expect(deskDateLabel("2026-12-31", { day: "numeric", timeZone: "Pacific/Kiritimati" })).toBe("31");
  });
});

describe("front desk roster", () => {
  const visit: DeskScheduleRow = {
    appointmentId: "a", practitionerId: "pat", practitionerColor: "teal",
    startsAt: "2026-01-01T10:00:00Z", endsAt: "2026-01-01T10:30:00Z",
    status: "confirmed", durationMinutes: 30, studioTimezone: "UTC",
    practitionerName: "Former name", serviceName: "Consultation", clientName: "Example",
  };

  it("keeps the active roster when the entire period has no appointments", () => {
    const active = [{ id: "pat", name: "Pat" }];
    expect(deskRoster(active, [])).toEqual([{ id: "pat", name: "Pat", color: null }]);
  });

  it("combines the current name with the appointment color", () => {
    expect(deskRoster([{ id: "pat", name: "Pat" }], [visit])).toEqual([{ id: "pat", name: "Pat", color: "teal" }]);
  });

  it("keeps a former practitioner with multiple visits exactly once", () => {
    const people = deskRoster([], [visit, { ...visit, appointmentId: "b" }]);
    expect(people.map(person => person.id)).toEqual(["pat"]);
  });

  it("groups all unassigned visits in one separate column", () => {
    const unassigned = {
      ...visit, appointmentId: "b", practitionerId: null, practitionerName: "Unassigned", practitionerColor: null,
    };
    const people = deskRoster([], [visit, unassigned, { ...unassigned, appointmentId: "c" }]);
    expect(people.map(person => person.id)).toEqual(["pat", "unassigned"]);
  });
});
