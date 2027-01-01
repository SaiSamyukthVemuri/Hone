import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ tables: {} as Record<string, unknown[]>, failing: "", opened: 0, selects: [] as string[], filters: [] as string[] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    db.opened += 1;
    return {
      from: (table: string) => {
        const answer = async () => (db.failing === "missing-" + table ? { data: null, error: null } : db.failing === table ? { data: null, error: { message: "down" } } : { data: db.tables[table] ?? [], error: null });
        const chain: Record<string, unknown> = { then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => answer().then(ok, no) };
        for (const m of ["eq", "lt", "gt", "gte", "lte", "order", "range"]) chain[m] = () => chain;
        chain.or = (filter: string) => {
          db.filters.push(`${table}: ${filter}`);
          return chain;
        };
        chain.select = (columns: string) => {
          db.selects.push(`${table}: ${columns}`);
          return chain;
        };
        return chain;
      },
    };
  },
}));
const reads = vi.hoisted(() => ({ defaults: vi.fn(), overrides: vi.fn(), blockouts: vi.fn() }));
vi.mock("@/lib/booking/queries", () => ({ getAvailabilityDefaults: reads.defaults, getOverridesForRange: reads.overrides, getBlockouts: reads.blockouts, getAppointmentsForRange: vi.fn() }));

import { openStretches } from "@/lib/booking/open-time";
import { buildDaySlots, filterFutureSlots, INTERNAL_SLOT_PACKING, type ReservationRow } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { loadOpenTime, openTime } from "@/lib/dashboard/open-time";

const TZ = "America/Toronto";
const NOW = new Date("2026-11-19T18:00:00Z");
const at = (date: string, time: string) => utcInstantFromLocal(date, time, TZ).toISOString();
let n = 0;
const held = (date: string, from: string, to: string, resource_key = "studio-1", source_kind = "appointment") =>
  ({ starts_at: at(date, from), ends_at: at(date, to), source_kind, source_id: `r${(n += 1)}`, resource_key }) as ReservationRow & { resource_key: string };

const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

describe("open stretches agree with the slots Hone offers", () => {
  it("for 400 random days, every offered start lies in a stretch and every stretch has an offered start", () => {
    const random = seeded(7);
    const pick = (max: number) => Math.floor(random() * max);
    let withOpenings = 0;
    for (let i = 0; i < 400; i += 1) {
      const date = ["2026-11-19", "2026-11-20", "2026-11-01", "2026-03-08"][pick(4)]!;
      const now = new Date(Date.parse(at(date, hhmm(7 * 60 + pick(10 * 60)))));
      const open = 8 * 60 + pick(8) * 15;
      const close = open + 60 + pick(32) * 15;
      const day = {
        dateStr: date,
        tz: TZ,
        duration: 15 + pick(8) * 15,
        buffer: pick(4) * 5,
        openTime: hhmm(open),
        closeTime: hhmm(close),
        reservations: Array.from({ length: pick(6) }, () => {
          const from = open - 60 + pick(48) * 15;
          return held(date, hhmm(from), hhmm(from + 15 + pick(8) * 15), "studio-1", ["appointment", "timed_block", "recurring_break"][pick(3)]);
        }),
      };
      const stretches = openStretches(day, now);
      const slots = filterFutureSlots(buildDaySlots({ ...day, options: INTERNAL_SLOT_PACKING }), now).map((s) => ({ start: Date.parse(s.start), end: Date.parse(s.end) }));
      for (const s of slots) expect(stretches.some((o) => o.startMs <= s.start && s.end <= o.endMs), `day ${i}`).toBe(true);
      for (const o of stretches) {
        const wholeSteps = o.endMs - o.startMs >= (day.duration + 15) * 60_000;
        if (wholeSteps) expect(slots.some((s) => o.startMs <= s.start && s.end <= o.endMs), `day ${i} ${JSON.stringify(day)} ${JSON.stringify(o)}`).toBe(true);
      }
      if (stretches.length > 0) withOpenings += 1;
    }
    expect(withOpenings).toBeGreaterThan(50);
  });
});

const hoursFor = (close = "17:00:00") => ({
  defaults: [1, 2, 3, 4, 5].map((day_of_week) => ({ day_of_week, is_open: true, open_time: "09:00:00", close_time: close })),
  overrides: [],
});
const run = (over: Partial<Parameters<typeof openTime>[0]> = {}) =>
  openTime({ timezone: TZ, bufferMinutes: 0, now: NOW, hours: hoursFor() as never, blockouts: [], reservations: [], calendars: [{ practitionerId: null, shortestVisit: 30 }], ...over });
const known = (r: ReturnType<typeof openTime>) => {
  if (!r.known) throw new Error(r.reason);
  return r;
};

describe("open time for the next 7 days", () => {
  it("is the working hours left, from now on, with nothing booked", () => {
    const r = known(run());
    expect(r.days.map((d) => d.minutes)).toEqual([240, 480, 0, 0, 480, 480, 480]);
    expect(r.minutes).toBe(2160);
  });

  it("takes out visits, breaks and blocked time, and gaps too short for any service", () => {
    const r = known(run({ reservations: [held("2026-11-20", "09:20", "12:00"), held("2026-11-20", "12:00", "13:00", "studio-1", "recurring_break"), held("2026-11-20", "15:00", "17:00", "studio-1", "timed_block")] }));
    expect(r.days[1]!.minutes).toBe(120);
  });

  it("answers for any days asked, and says which ones are closed", () => {
    const r = known(run({ dates: ["2026-11-27", "2026-11-28", "2026-11-30"], blockouts: [{ starts_on: "2026-11-30", ends_on: "2026-11-30" }], reservations: [held("2026-11-27", "09:00", "17:00")] }));
    expect(r.days.map((d) => [d.date, d.minutes, d.works])).toEqual([["2026-11-27", 0, true], ["2026-11-28", 0, false], ["2026-11-30", 0, false]]);
  });

  it("a closed day and the weekend have none", () => {
    expect(known(run({ blockouts: [{ starts_on: "2026-11-20", ends_on: "2026-11-23" }] })).days.map((d) => d.minutes)).toEqual([240, 0, 0, 0, 0, 480, 480]);
  });

  it("the first opening is the first time Find a time would offer", () => {
    const reservations = [held("2026-11-19", "13:00", "17:00"), held("2026-11-20", "09:00", "10:00")];
    const first = known(run({ reservations })).firstStart;
    const slots = buildDaySlots({ dateStr: "2026-11-20", tz: TZ, duration: 30, buffer: 0, openTime: "09:00", closeTime: "17:00", reservations, options: INTERNAL_SLOT_PACKING });
    expect(first).toBe(slots[0]!.start);
  });

  it("two people with their own calendars add up, and each loses only their own bookings", () => {
    const calendars = [{ practitionerId: "pr-1", shortestVisit: 30 }, { practitionerId: "pr-2", shortestVisit: 30 }];
    const hours = { defaults: ["pr-1", "pr-2"].flatMap((practitioner_id) => hoursFor().defaults.map((d) => ({ ...d, practitioner_id }))), overrides: [] } as never;
    const r = known(run({ calendars, hours, reservations: [held("2026-11-20", "09:00", "13:00", "pr-2")] }));
    expect(r.days[1]!.minutes).toBe(480 + 240);
  });

  it("fully booked is a known zero, a week off is closed, and no hours at all is unknown", () => {
    const full = Array.from({ length: 7 }, (_, i) => held(`2026-11-${19 + i}`, "09:00", "17:00"));
    expect(run({ reservations: full })).toMatchObject({ known: true, minutes: 0, firstStart: null, worksThisWeek: true });
    expect(run({ blockouts: [{ starts_on: "2026-11-01", ends_on: "2026-12-31" }] })).toMatchObject({ known: true, minutes: 0, worksThisWeek: false });
    expect(run({ hours: { defaults: [], overrides: [] } as never })).toEqual({ known: false, reason: "no_hours" });
    expect(run({ calendars: [] })).toEqual({ known: false, reason: "nobody" });
  });
});

describe("reading it", () => {
  const owner = { id: "pr-1", role: "owner" };
  const studio = { id: "studio-1", timezone: TZ, buffer_minutes: 0, practitioner_capacity_enabled: false, practitioner_capacity_booking_enabled: false } as Parameters<typeof loadOpenTime>[1];
  beforeEach(() => {
    db.tables = { services: [{ id: "s1", default_duration_minutes: 60 }, { id: "s2", default_duration_minutes: 30 }], studio_calendar_reservations: [] };
    db.failing = "";
    db.opened = 0;
    db.selects = [];
    reads.defaults.mockReset().mockResolvedValue(hoursFor().defaults);
    reads.overrides.mockReset().mockResolvedValue([]);
    reads.blockouts.mockReset().mockResolvedValue([]);
  });

  it("a practitioner gets nothing and no read is made", async () => {
    expect(await loadOpenTime({ id: "pr-2", role: "practitioner" }, studio, "everyone", NOW)).toBeNull();
    expect(db.opened).toBe(0);
    expect(reads.defaults).not.toHaveBeenCalled();
  });

  it("reads no price", async () => {
    expect(await loadOpenTime(owner, studio, "everyone", NOW)).toMatchObject({ known: true, minutes: 2160 });
    expect(db.selects.join(" ")).not.toMatch(/price|cents|amount|\*/);
  });

  it("says why when it cannot be known: bookings paused, no service, nobody assigned", async () => {
    const capacity = { ...studio, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    expect(await loadOpenTime(owner, { ...capacity, practitioner_capacity_booking_enabled: false }, "everyone", NOW)).toEqual({ known: false, reason: "paused" });
    expect(await loadOpenTime(owner, capacity, "everyone", NOW)).toEqual({ known: false, reason: "nobody" });
    expect(db.filters, "a service only staff can book still fills a day").toContain("services: active.eq.true,staff_booking.eq.enabled");
    db.tables.services = [];
    expect(await loadOpenTime(owner, studio, "everyone", NOW)).toEqual({ known: false, reason: "no_services" });
  });

  it("Mine counts the owner's calendar only when each person has their own", async () => {
    const capacity = { ...studio, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    db.tables.practitioners = [{ id: "pr-1", service_practitioners: [{ service_id: "s1" }] }, { id: "pr-2", service_practitioners: [{ service_id: "s2" }] }, { id: "pr-3", service_practitioners: [{ service_id: "retired" }] }];
    reads.defaults.mockResolvedValue(["pr-1", "pr-2", "pr-3"].flatMap((practitioner_id) => hoursFor().defaults.map((d) => ({ ...d, practitioner_id }))));
    expect(await loadOpenTime(owner, capacity, "everyone", NOW)).toMatchObject({ known: true, minutes: 4320 });
    expect(await loadOpenTime(owner, capacity, "mine", NOW)).toMatchObject({ known: true, minutes: 2160 });
  });

  it.each(["services", "studio_calendar_reservations", "practitioners"])("a missing %s payload cannot imply unbooked hours", async (table) => {
    db.failing = "missing-" + table;
    const capacity = { ...studio, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    await expect(loadOpenTime(owner, capacity, "everyone", NOW)).rejects.toThrow("Failed to load open time");
  });
  it("cannot infer a complete schedule from truncated or absent hours and closures", async () => {
    const q = await vi.importActual<typeof import("@/lib/booking/queries")>("@/lib/booking/queries");
    const cases = [
      ["studio_availability_default", () => q.getAvailabilityDefaults(studio.id, true)],
      ["studio_availability_overrides", () => q.getOverridesForRange(studio.id, "2026-11-18", "2026-11-24", true)],
      ["studio_blockouts", () => q.getBlockouts(studio.id, true)],
    ] as const;
    for (const [table, read] of cases) {
      db.failing = "missing-" + table;
      await expect(read()).rejects.toThrow("Incomplete open time");
      db.failing = "";
      db.tables[table] = Array.from({ length: 1000 }, (_, id) => ({ id }));
      await expect(read()).rejects.toThrow("Incomplete open time");
      db.tables[table] = [];
      await expect(read()).resolves.toEqual([]);
    }
  });
  it.each(["services", "studio_calendar_reservations"])("a failed read of %s is a failure, never an empty or open week", async (table) => {
    db.failing = table;
    await expect(loadOpenTime(owner, studio, "everyone", NOW)).rejects.toThrow("Failed to load open time");
  });
});
