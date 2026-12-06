import { describe, expect, it } from "vitest";
import { getAvailableSlots } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const STUDIO = "studio-1";

const MONDAY = "2026-01-05";
const MONDAY_NZST = "2026-07-06";

const MON = 1;
const TUE = 2;

const HOURS: Record<number, { open: string; close: string }> = {
  [MON]: { open: "09:00:00", close: "10:00:00" },
  [TUE]: { open: "14:00:00", close: "15:00:00" },
};

type Probe = { daysQueried: number[] };

function mock(probe: Probe) {
  function builder(table: string) {
    const f: Record<string, unknown> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = {};
    for (const m of ["select", "lte", "gte", "lt", "gt", "order"]) b[m] = () => b;
    b.eq = (col: string, val: unknown) => {
      f[col] = val;
      if (table === "studio_availability_default" && col === "day_of_week") {
        probe.daysQueried.push(val as number);
      }
      return b;
    };
    b.is = (col: string, val: unknown) => {
      f[col] = val;
      return b;
    };
    const resolve = () => {
      if (table === "studio_blockouts") return { data: [], error: null };
      if (table === "studio_availability_overrides") return { data: null, error: null };
      if (table === "studio_availability_default") {
        const dow = f.day_of_week as number;
        const h = HOURS[dow];
        return {
          data: h ? { is_open: true, open_time: h.open, close_time: h.close } : null,
          error: null,
        };
      }
      if (table === "studio_calendar_reservations") return { data: [], error: null };
      return { data: null, error: null };
    };
    b.maybeSingle = () => Promise.resolve(resolve());
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onF, onR);
    return b;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from: (t: string) => builder(t) } as any;
}

const studio = (tz: string) => ({
  id: STUDIO,
  timezone: tz,
  default_appointment_duration_minutes: 60,
  buffer_minutes: 0,
  practitioner_capacity_enabled: false,
});

describe("BOOK-TZ-01 — the requested local date owns its own weekday", () => {
  it.each([
    ["UTC", "UTC", MONDAY],
    ["America/Toronto — west of UTC, control", "America/Toronto", MONDAY],
    ["Pacific/Auckland — UTC+13, NZDT", "Pacific/Auckland", MONDAY],
    ["Pacific/Kiritimati — UTC+14, the extreme", "Pacific/Kiritimati", MONDAY],
    ["Pacific/Auckland — UTC+12, NZST, not a DST artefact", "Pacific/Auckland", MONDAY_NZST],
  ])("%s: a Monday queries MONDAY's weekly hours", async (_label, tz, date) => {
    const probe: Probe = { daysQueried: [] };
    const slots = await getAvailableSlots(mock(probe), studio(tz), date);

    expect(
      probe.daysQueried,
      `${tz} on ${date}: the engine consulted weekday(s) ${probe.daysQueried.join(", ")} ` +
        `for a date whose intrinsic weekday is ${MON} (Monday)`,
    ).not.toHaveLength(0);
    for (const d of probe.daysQueried) expect(d).toBe(MON);

    expect(slots.map((s) => s.start)).toEqual([
      utcInstantFromLocal(date, "09:00", tz).toISOString(),
    ]);
  });

  it("the same date string yields the same weekday in every zone", async () => {
    const seen = new Set<number>();
    for (const tz of ["UTC", "America/Toronto", "Pacific/Auckland", "Pacific/Kiritimati"]) {
      const probe: Probe = { daysQueried: [] };
      await getAvailableSlots(mock(probe), studio(tz), MONDAY);
      for (const d of probe.daysQueried) seen.add(d);
    }
    expect([...seen]).toEqual([MON]);
  });

  it("NON-VACUITY: the mock really can tell the two weekdays apart", async () => {
    const probe: Probe = { daysQueried: [] };
    const tuesday = "2026-01-06";
    const slots = await getAvailableSlots(mock(probe), studio("UTC"), tuesday);
    for (const d of probe.daysQueried) expect(d).toBe(TUE);
    expect(slots.map((s) => s.start)).toEqual([
      utcInstantFromLocal(tuesday, "14:00", "UTC").toISOString(),
    ]);
  });

  it("TIMEZONE STILL GOVERNS THE INSTANT, which this repair must not touch", async () => {
    const instants = new Set<string>();
    for (const tz of ["UTC", "America/Toronto", "Pacific/Auckland", "Pacific/Kiritimati"]) {
      const slots = await getAvailableSlots(mock({ daysQueried: [] }), studio(tz), MONDAY);
      expect(slots).toHaveLength(1);
      instants.add(slots[0]!.start);
    }
    expect(instants.size, "the zone must still decide the UTC instant").toBe(4);
  });
});
