import { describe, expect, it } from "vitest";
import { getAvailableSlots } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";
import { resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";
import { appointmentsOutsideHours } from "@/lib/booking/availability-conflicts";
import { computeEffectiveOverrides, computeEffectiveWeek } from "@/lib/booking/practitioner-availability";
import type { StudioAvailabilityDefault } from "@/lib/types/database";

// HON-48 slice 1b (0417): the owner's practitioner-hours switch. With capacity
// OFF and the switch ON, every TypeScript reader uses the practitioner's OWN
// hours for the WINDOW, while reservations stay keyed to the studio (no
// parallel bookings). The SQL readers are proved on the same rows in
// tests/db/practitioner-hours-switch.db.test.ts.

const TZ = "America/Toronto";
const DATE = "2026-07-06"; // a Monday
const DOW = 1;
const localISO = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
const starts = (slots: { start: string }[]) => slots.map((s) => s.start);
const P1 = "practitioner-1";
const P2 = "practitioner-2";
const STUDIO = "studio-1";

type Win = { practitioner_id: string | null; is_open: boolean; open_time: string; close_time: string };
type Res = { starts_at: string; ends_at: string };
// Filter-AWARE Supabase mock: it honours the practitioner_id / resource_key /
// studio_id filters the engine applies, so per-practitioner precedence and the
// resource_key reservation split are exercised deterministically.
function mock(data: {
  blockouts?: unknown[];
  overrides?: Win[];
  defaults?: Win[];
  reservationsByKey?: Record<string, Res[]>;
  failAt?: { table: string; practitioner?: string | null };
}) {
  function builder(table: string) {
    const f: Record<string, unknown> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = {};
    for (const m of ["select", "lte", "gte", "lt", "gt", "order"]) b[m] = () => b;
    b.eq = (col: string, val: unknown) => {
      f[col] = val;
      return b;
    };
    b.is = (col: string, val: unknown) => {
      f[col] = val;
      return b;
    };
    const resolve = () => {
      if (data.failAt?.table === table &&
          (!("practitioner" in data.failAt) || data.failAt.practitioner === f.practitioner_id)) {
        return { data: null, error: { code: "XX000", message: "synthetic private availability diagnostic" } };
      }
      if (table === "studio_blockouts") return { data: data.blockouts ?? [] };
      if (table === "studio_availability_overrides") {
        const want = "practitioner_id" in f ? f.practitioner_id : null;
        return { data: (data.overrides ?? []).find((r) => r.practitioner_id === want) ?? null };
      }
      if (table === "studio_availability_default") {
        const want = "practitioner_id" in f ? f.practitioner_id : null;
        return { data: (data.defaults ?? []).find((r) => r.practitioner_id === want) ?? null };
      }
      if (table === "studio_calendar_reservations") {
        const key = (f.resource_key ?? f.studio_id) as string;
        return { data: (data.reservationsByKey ?? {})[key] ?? [] };
      }
      return { data: null };
    };
    b.maybeSingle = () => Promise.resolve(resolve());
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onF, onR);
    return b;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from: (t: string) => builder(t) } as any;
}

const studio = (flags: { capacity?: boolean; hours?: boolean }) => ({
  id: STUDIO,
  timezone: TZ,
  default_appointment_duration_minutes: 60,
  buffer_minutes: 0,
  practitioner_capacity_enabled: flags.capacity ?? false,
  practitioner_hours_enabled: flags.hours ?? false,
});
const studioWide: Win = { practitioner_id: null, is_open: true, open_time: "09:00", close_time: "17:00" };
const p1Hours: Win = { practitioner_id: P1, is_open: true, open_time: "10:00", close_time: "14:00" };

describe("practitionerHoursOn", () => {
  it("is capacity OR the owner's switch", () => {
    expect(practitionerHoursOn({})).toBe(false);
    expect(practitionerHoursOn({ practitioner_capacity_enabled: true })).toBe(true);
    expect(practitionerHoursOn({ practitioner_hours_enabled: true })).toBe(true);
    expect(practitionerHoursOn({ practitioner_capacity_enabled: false, practitioner_hours_enabled: false })).toBe(false);
  });
});

describe("getAvailableSlots with the switch ON and capacity OFF", () => {
  const data = (reservationsByKey: Record<string, Res[]> = {}) =>
    mock({ defaults: [studioWide, p1Hours], reservationsByKey });

  it("uses the practitioner's own hours as the window", async () => {
    const slots = await getAvailableSlots(data(), studio({ hours: true }), DATE, 60, undefined, P1);
    expect(starts(slots)[0]).toBe(localISO("10:00"));
    expect(starts(slots).at(-1)).toBe(localISO("13:00"));
  });

  it("a practitioner with no own rows inherits the studio hours", async () => {
    const slots = await getAvailableSlots(data(), studio({ hours: true }), DATE, 60, undefined, P2);
    expect(starts(slots)[0]).toBe(localISO("09:00"));
    expect(starts(slots).at(-1)).toBe(localISO("16:00"));
  });

  it("reservations stay studio-keyed: another practitioner's booking still blocks the time", async () => {
    const reservations = { [STUDIO]: [{ starts_at: localISO("11:00"), ends_at: localISO("12:00") }] };
    const slots = await getAvailableSlots(data(reservations), studio({ hours: true }), DATE, 60, undefined, P1);
    expect(starts(slots)).not.toContain(localISO("11:00"));
    // In capacity mode the same studio-keyed row would not be read for P1.
    const cap = await getAvailableSlots(data(reservations), studio({ capacity: true }), DATE, 60, undefined, P1);
    expect(starts(cap)).toContain(localISO("11:00"));
  });

  it("switch OFF and capacity OFF: the practitioner's retained rows are ignored (unchanged behaviour)", async () => {
    const slots = await getAvailableSlots(data(), studio({}), DATE, 60, undefined, P1);
    expect(starts(slots)[0]).toBe(localISO("09:00"));
    expect(starts(slots).at(-1)).toBe(localISO("16:00"));
  });
});

describe("Calendar Day, the conflict helper and slots agree under the switch", () => {
  const row = (w: Win) =>
    ({ id: `d${w.practitioner_id}`, studio_id: STUDIO, day_of_week: DOW, ...w }) as unknown as StudioAvailabilityDefault & { practitioner_id: string | null };
  const defaults = [row(studioWide), row(p1Hours)];

  it("Calendar Day's column for P1 shows P1's hours only when hours are on", () => {
    const on = resolvePractitionerDayAvailability({ date: DATE, dayOfWeek: DOW, defaults, overrides: [], practitionerId: P1, capacityEnabled: practitionerHoursOn({ practitioner_hours_enabled: true }) });
    expect(on.availability).toEqual({ isOpen: true, openTime: "10:00", closeTime: "14:00" });
    const off = resolvePractitionerDayAvailability({ date: DATE, dayOfWeek: DOW, defaults, overrides: [], practitionerId: P1, capacityEnabled: practitionerHoursOn({}) });
    expect(off.availability).toEqual({ isOpen: true, openTime: "09:00", closeTime: "17:00" });
  });

  it("an hour is bookable in getAvailableSlots exactly when Calendar Day shows it open and the conflict helper does not flag it", async () => {
    const slots = starts(await getAvailableSlots(mock({ defaults: [studioWide, p1Hours] }), studio({ hours: true }), DATE, 60, undefined, P1));
    const week = computeEffectiveWeek([row(studioWide)], [row(p1Hours)]);
    const overrides = computeEffectiveOverrides([], []);
    const cal = resolvePractitionerDayAvailability({ date: DATE, dayOfWeek: DOW, defaults, overrides: [], practitionerId: P1, capacityEnabled: true }).availability!;
    for (let h = 6; h < 22; h++) {
      const hh = `${String(h).padStart(2, "0")}:00`;
      const start = localISO(hh);
      const end = new Date(Date.parse(start) + 3600_000).toISOString();
      const bookable = slots.includes(start);
      const calOpen = hh >= cal.openTime! && `${String(h + 1).padStart(2, "0")}:00` <= cal.closeTime!;
      const flagged = appointmentsOutsideHours({ appointments: [{ starts_at: start, ends_at: end }], week, overrides, timezone: TZ }).length === 1;
      expect(bookable, hh).toBe(calOpen);
      expect(flagged, hh).toBe(!calOpen);
    }
  });
});
