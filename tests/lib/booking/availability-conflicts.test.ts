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

// Codex P2s on #1975: the read must cover EVERY appointment in the window (no
// silent row cap), and its date window must be exactly the one the overrides
// were loaded for.
import { findPractitionerAvailabilityConflicts, AVAILABILITY_CONFLICT_HORIZON_DAYS } from "@/lib/booking/availability-conflicts";
import { addDays, todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import type { SupabaseClient } from "@supabase/supabase-js";

function conflictClient(opts: {
  appointments: { starts_at: string; ends_at: string }[];
  overrides?: { effective_date: string; is_open: boolean; open_time: string | null; close_time: string | null; practitioner_id: string | null }[];
  defaults?: { day_of_week: number; is_open: boolean; open_time: string | null; close_time: string | null; practitioner_id: string | null }[];
}) {
  const seen: { table: string; filters: Record<string, unknown>; range?: [number, number] }[] = [];
  return {
    seen,
    client: {
      from(table: string) {
        const rec: { table: string; filters: Record<string, unknown>; range?: [number, number] } = { table, filters: {} };
        seen.push(rec);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const b: any = {};
        b.select = () => b;
        b.order = () => b;
        for (const op of ["eq", "is", "gte", "lte", "lt", "gt"]) {
          b[op] = (col: string, val: unknown) => { rec.filters[`${op}:${col}`] = val; return b; };
        }
        b.limit = (n: number) => { rec.range = [0, n - 1]; return b; };
        b.range = (from: number, to: number) => { rec.range = [from, to]; return b; };
        const resolve = () => {
          if (table === "appointments") {
            const lt = rec.filters["lt:starts_at"] as string;
            const rows = opts.appointments.filter((a) => a.starts_at < lt);
            const [from, to] = rec.range ?? [0, rows.length - 1];
            return { data: rows.slice(from, to + 1), error: null };
          }
          const pid = rec.filters["eq:practitioner_id"] ?? (rec.filters["is:practitioner_id"] === null ? null : undefined);
          if (table === "studio_availability_overrides") {
            const lo = rec.filters["gte:effective_date"] as string;
            const hi = rec.filters["lte:effective_date"] as string;
            return { data: (opts.overrides ?? []).filter((o) => o.practitioner_id === pid && o.effective_date >= lo && o.effective_date <= hi), error: null };
          }
          if (table === "studio_availability_default") return { data: (opts.defaults ?? []).filter((d) => d.practitioner_id === pid), error: null };
          return { data: [], error: null };
        };
        b.then = (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(f, r);
        return b;
      },
    } as unknown as SupabaseClient,
  };
}

describe("findPractitionerAvailabilityConflicts reads the whole window", () => {
  const TZ = "UTC";
  const studio = { id: "s", timezone: TZ };
  const allWeek = (pid: string | null) =>
    Array.from({ length: 7 }, (_, d) => ({ day_of_week: d, is_open: true, open_time: "09:00:00", close_time: "17:00:00", practitioner_id: pid }));
  const day = (n: number) => addDays(todayInTz(TZ), n);

  it("finds a conflict after the first 1,000 appointments (no silent row cap)", async () => {
    // 1,200 in-hours bookings on day 2, then one at 20:00 on day 3.
    const inside = Array.from({ length: 1200 }, (_, i) => {
      const s = new Date(Date.parse(`${day(2)}T09:00:00.000Z`) + (i % 16) * 30 * 60000 + Math.floor(i / 16));
      return { starts_at: s.toISOString(), ends_at: new Date(s.getTime() + 30 * 60000).toISOString() };
    });
    const late = { starts_at: `${day(3)}T20:00:00.000Z`, ends_at: `${day(3)}T20:30:00.000Z` };
    const { client } = conflictClient({ appointments: [...inside, late], defaults: allWeek(null) });
    const out = await findPractitionerAvailabilityConflicts(client, studio, "p1");
    expect(out).toEqual([{ startsAt: late.starts_at, endsAt: late.ends_at }]);
  });

  it("reads appointments only through the last date whose overrides were loaded", async () => {
    const last = day(AVAILABILITY_CONFLICT_HORIZON_DAYS);
    const { client, seen } = conflictClient({ appointments: [], defaults: allWeek(null) });
    await findPractitionerAvailabilityConflicts(client, studio, "p1");
    const appts = seen.find((r) => r.table === "appointments")!;
    const ovr = seen.filter((r) => r.table === "studio_availability_overrides");
    expect(ovr.every((r) => r.filters["lte:effective_date"] === last)).toBe(true);
    // Exclusive cutoff: local midnight at the start of the day AFTER the last loaded override date.
    expect(appts.filters["lt:starts_at"]).toBe(utcInstantFromLocal(addDays(last, 1), "00:00", TZ).toISOString());
  });

  it("an override-opened booking the day after the window is not misreported as a conflict", async () => {
    // Overrides are loaded through `last` only; a booking on the next day must
    // not be read, or its override-opened hours look closed.
    const last = addDays(day(AVAILABILITY_CONFLICT_HORIZON_DAYS), 1);
    const closedWeek = Array.from({ length: 7 }, (_, d) => ({ day_of_week: d, is_open: false, open_time: null, close_time: null, practitioner_id: null }));
    const appt = { starts_at: `${last}T10:00:00.000Z`, ends_at: `${last}T10:30:00.000Z` };
    const { client } = conflictClient({
      appointments: [appt],
      defaults: closedWeek,
      overrides: [{ effective_date: last, is_open: true, open_time: "09:00:00", close_time: "12:00:00", practitioner_id: "p1" }],
    });
    expect(await findPractitionerAvailabilityConflicts(client, studio, "p1")).toEqual([]);
  });
});

// Codex P2 on #1975: the end is compared as the ACTUAL local wall-clock end,
// the way the DB validator (0152) reads it, never start + elapsed minutes.
describe("appointmentsOutsideHours across DST", () => {
  const TZ = "America/New_York";
  const weekWith = (open: string, close: string) =>
    computeEffectiveWeek(
      Array.from({ length: 7 }, (_, d) => row(d, open, close)),
      null,
    );
  function row(d: number, open: string, close: string) {
    return { id: `x${d}`, studio_id: "s", practitioner_id: null, day_of_week: d, is_open: true, open_time: open, close_time: close } as unknown as StudioAvailabilityDefault;
  }

  it("spring forward: 06:30Z-07:30Z on 2027-03-14 ends at 03:30 local, outside a 01:00-03:00 window", () => {
    const out = appointmentsOutsideHours({
      appointments: [{ starts_at: "2027-03-14T06:30:00.000Z", ends_at: "2027-03-14T07:30:00.000Z" }],
      week: weekWith("01:00", "03:00"),
      overrides: [],
      timezone: TZ,
    });
    expect(out).toHaveLength(1);
  });

  it("fall back: 05:30Z-06:30Z on 2027-11-07 ends at 01:30 local, inside a 01:00-02:00 window", () => {
    const out = appointmentsOutsideHours({
      appointments: [{ starts_at: "2027-11-07T05:30:00.000Z", ends_at: "2027-11-07T06:30:00.000Z" }],
      week: weekWith("01:00", "02:00"),
      overrides: [],
      timezone: TZ,
    });
    expect(out).toEqual([]);
  });
});
