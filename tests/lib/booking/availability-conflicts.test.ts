import { describe, expect, it } from "vitest";
import { appointmentsOutsideHours } from "@/lib/booking/availability-conflicts";
import { computeEffectiveOverrides, computeEffectiveWeek } from "@/lib/booking/practitioner-availability";
import { resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";
import type { StudioAvailabilityDefault, StudioAvailabilityOverride } from "@/lib/types/database";

// HON-48 item 4: after an hours change, list the practitioner's appointments
// that now fall outside their hours, by the SAME saved rows and precedence
// Calendar Day uses. Read-only: the function returns intervals; it never
// touches an appointment.

const P = "pat";
const day = (dow: number, open: string | null, close: string | null, practitionerId: string | null = P) =>
  ({ id: `d${dow}${practitionerId}`, studio_id: "s", practitioner_id: practitionerId, day_of_week: dow, is_open: open !== null, open_time: open, close_time: close }) as unknown as StudioAvailabilityDefault & { practitioner_id: string | null };
const ovr = (date: string, open: string | null, close: string | null, practitionerId: string | null = P) =>
  ({ id: `o${date}${practitionerId}`, studio_id: "s", practitioner_id: practitionerId, effective_date: date, is_open: open !== null, open_time: open, close_time: close, note: null }) as unknown as StudioAvailabilityOverride & { practitioner_id: string | null };

// 2031-09-15 is a Monday (dow 1); 2031-09-16 a Tuesday.
const studioDefaults = [day(1, "09:00", "17:00", null), day(2, "09:00", "17:00", null)];
const personalDefaults = [day(1, "10:00", "14:00")];
const studioOverrides = [ovr("2031-09-16", "09:00", "12:00", null)];
const personalOverrides = [ovr("2031-09-22", null, null)]; // a day off (Monday)

const week = computeEffectiveWeek(studioDefaults, personalDefaults);
const overrides = computeEffectiveOverrides(studioOverrides, personalOverrides);
const appt = (start: string, end: string) => ({ starts_at: `${start}:00.000Z`, ends_at: `${end}:00.000Z` });

describe("appointmentsOutsideHours", () => {
  it("flags exactly the appointments outside the effective window, in order", () => {
    const appointments = [
      appt("2031-09-22T10:00", "2031-09-22T11:00"), // personal day off
      appt("2031-09-15T10:00", "2031-09-15T11:00"), // inside personal 10-14
      appt("2031-09-15T09:00", "2031-09-15T10:00"), // before personal open
      appt("2031-09-15T13:30", "2031-09-15T14:30"), // runs past personal close
      appt("2031-09-16T11:00", "2031-09-16T12:00"), // inside studio override 9-12
      appt("2031-09-16T12:00", "2031-09-16T13:00"), // after studio override close
      appt("2031-09-17T10:00", "2031-09-17T11:00"), // Wednesday: no row at all = closed
    ];
    const out = appointmentsOutsideHours({ appointments, week, overrides, timezone: "UTC" });
    expect(out.map((c) => c.startsAt)).toEqual([
      "2031-09-15T09:00:00.000Z",
      "2031-09-15T13:30:00.000Z",
      "2031-09-16T12:00:00.000Z",
      "2031-09-17T10:00:00.000Z",
      "2031-09-22T10:00:00.000Z",
    ]);
  });

  it("reads the window in the studio timezone", () => {
    // 15:00Z is 11:00 in New York (EDT), inside 10-14 on the Monday.
    const out = appointmentsOutsideHours({
      appointments: [appt("2031-09-15T15:00", "2031-09-15T16:00")],
      week, overrides, timezone: "America/New_York",
    });
    expect(out).toEqual([]);
  });

  it("agrees with Calendar Day's per-practitioner window on every date (one source of truth)", () => {
    const defaults = [...studioDefaults, ...personalDefaults];
    const allOverrides = [...studioOverrides, ...personalOverrides];
    for (const date of ["2031-09-15", "2031-09-16", "2031-09-17", "2031-09-22"]) {
      const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
      const cal = resolvePractitionerDayAvailability({ date, dayOfWeek: dow, defaults, overrides: allOverrides, practitionerId: P, capacityEnabled: true });
      // Probe each half hour of the day: an appointment there is "outside" for
      // the conflict list exactly when Calendar Day shows that time as closed.
      for (let m = 0; m < 24 * 60; m += 30) {
        const hh = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        const end = new Date(Date.parse(`${date}T${hh}:00.000Z`) + 30 * 60000).toISOString();
        const outside = appointmentsOutsideHours({ appointments: [{ starts_at: `${date}T${hh}:00.000Z`, ends_at: end }], week, overrides, timezone: "UTC" }).length === 1;
        const a = cal.availability;
        const open = !!a && a.isOpen && !!a.openTime && !!a.closeTime && hh >= a.openTime.slice(0, 5) && m + 30 <= Number(a.closeTime.slice(0, 2)) * 60 + Number(a.closeTime.slice(3, 5));
        expect(outside, `${date} ${hh}`).toBe(!open);
      }
    }
  });
});
