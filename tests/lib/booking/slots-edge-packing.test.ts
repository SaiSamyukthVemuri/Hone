import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getAvailableSlots } from "@/lib/booking/slots";
import { localTimeString12h, utcInstantFromLocal } from "@/lib/booking/tz";
const TZ = "America/Toronto";
const DATE = "2026-07-06";
function localISO(hhmm: string, date: string = DATE): string {
  return utcInstantFromLocal(date, hhmm, TZ).toISOString();
}
const ms = (hhmm: string, date: string = DATE) => new Date(localISO(hhmm, date)).getTime();
const studio = (bufferMinutes: number) => ({
  id: "s1",
  timezone: TZ,
  default_appointment_duration_minutes: 60,
  buffer_minutes: bufferMinutes,
});
function mockSupabase(d: {
  blockouts?: unknown[];
  override?: unknown | null;
  defaultRow?: unknown | null;
  reservations?: {
    starts_at: string;
    ends_at: string;
    source_kind?: string;
    source_id?: string;
  }[];
}) {
  const results: Record<string, { data: unknown }> = {
    studio_blockouts: { data: d.blockouts ?? [] },
    studio_availability_overrides: { data: d.override ?? null },
    studio_availability_default: { data: d.defaultRow ?? null },
    studio_calendar_reservations: { data: d.reservations ?? [] },
  };
  function builder(table: string) {
    const result = results[table] ?? { data: null };
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "lte", "gte", "lt", "gt", "order"]) {
      b[m] = () => b;
    }
    b.maybeSingle = () => Promise.resolve(result);
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(onF, onR);
    return b;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from: (t: string) => builder(t) } as any;
}
const hours = (open: string, close: string) => ({
  is_open: true,
  open_time: `${open}:00`,
  close_time: `${close}:00`,
});
const OPEN_09_17 = hours("09:00", "17:00");
const PACK = { packAgainstClosingEdge: true } as const;
const starts = (slots: { start: string }[]) => slots.map((s) => s.start);
const appt = (s: string, e: string, date = DATE) => ({
  starts_at: localISO(s, date),
  ends_at: localISO(e, date),
  source_kind: "appointment",
  source_id: "appt-1",
});
const block = (s: string, e: string, date = DATE) => ({
  starts_at: localISO(s, date),
  ends_at: localISO(e, date),
  source_kind: "timed_block",
  source_id: "blk-1",
});
type PackedOpts = {
  duration?: number;
  buffer?: number;
  day?: unknown;
  noAvailabilityRow?: boolean;
  override?: unknown;
  reservations?: ReturnType<typeof appt>[];
  date?: string;
  blockouts?: unknown[];
  capacity?: boolean;
  practitionerId?: string | null;
  exclude?: { sourceKind: "appointment"; sourceId: string };
};
function packed(opts: PackedOpts) {
  return getAvailableSlots(
    mockSupabase({
      defaultRow: opts.noAvailabilityRow ? null : (opts.day ?? OPEN_09_17),
      override: opts.override ?? null,
      reservations: opts.reservations ?? [],
      blockouts: opts.blockouts ?? [],
    }),
    opts.capacity
      ? { ...studio(opts.buffer ?? 0), practitioner_capacity_enabled: true }
      : studio(opts.buffer ?? 0),
    opts.date ?? DATE,
    opts.duration ?? 45,
    opts.exclude,
    opts.practitionerId ?? undefined,
    PACK,
  );
}
const at = (
  duration: number,
  buffer: number,
  ...reservations: ReturnType<typeof appt>[]
): PackedOpts => ({ duration, buffer, reservations });
const excl = (sourceId: string) => ({ sourceKind: "appointment" as const, sourceId });
function unpacked(
  duration: number,
  buffer = 0,
  reservations: ReturnType<typeof appt>[] = [],
  options?: Parameters<typeof getAvailableSlots>[6],
) {
  return getAvailableSlots(
    mockSupabase({ defaultRow: OPEN_09_17, reservations }),
    studio(buffer),
    DATE,
    duration,
    undefined,
    undefined,
    options,
  );
}
const read = (p: string) =>
  readFileSync(path.resolve(__dirname, "../../../", p), "utf8");
const hourly = (last: string) => [
  ...["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00"].map((t) =>
    localISO(t),
  ),
  localISO(last),
];
describe("closing-edge anchor per service duration", () => {
  it.each([
    [45, "16:15"],
    [30, "16:30"],
    [37, "16:23"],
    [50, "16:10"],
    [60, "16:00"],
  ])("%i minutes: anchor at %s, ending at 17:00 at any buffer", async (duration, anchor) => {
    for (const buffer of [0, 5, 15, 30, 45, 60]) {
      const slots = await packed({ duration, buffer });
      expect(slots.find((x) => x.start === localISO(anchor))?.end).toBe(
        localISO("17:00"),
      );
    }
  });
  it("45 minutes: the dominated 16:00 is repacked to 16:15, count neutral", async () => {
    const after = await packed({ duration: 45 });
    expect(starts(after)).toEqual(hourly("16:15"));
    expect(after).toHaveLength((await unpacked(45)).length);
  });
  it("60 minutes: the anchor is kept and matches the unpacked list", async () => {
    const after = starts(await packed({ duration: 60 }));
    expect(after).toEqual(hourly("16:00"));
    expect(after).toEqual(starts(await unpacked(60)));
  });
  it("30 minutes: keeps the non-terminal 16:00 and adds one choice", async () => {
    const after = await packed({ duration: 30 });
    expect(starts(after)).toContain(localISO("16:00"));
    expect(after.length).toBe((await unpacked(30)).length + 1);
  });
});
describe("packed slots around reservations, overrides and exclusions", () => {
  const BEFORE = appt("13:00", "14:00");
  const AFTER = appt("10:00", "11:00");
  const TAIL = appt("16:00", "17:00");
  const cases: [string, PackedOpts, string[], string[], string?][] = [
    ["37 minutes: no rounding to 15", { duration: 37 }, [], ["16:15", "16:30"], "16:23"],
    ["before an appointment: start - duration - buffer", at(60, 30, BEFORE), ["11:30"], []],
    ["the backward anchor keeps the trailing buffer", at(60, 45, BEFORE), ["11:15"], ["11:30"]],
    ["a backward anchor before a tail block", at(60, 0, block("16:00", "17:00")), ["15:00"], []],
    ["after an appointment: end + current buffer", at(60, 15, AFTER), ["11:15"], ["11:00"]],
    ["buffer 0 packs exactly at the appointment end", at(60, 0, AFTER), ["11:00"], []],
    ["a terminal forward anchor", at(45, 0, appt("15:00", "16:00")), ["16:00", "16:15"], []],
    [
      "a block has no buffer; the backward anchor uses the candidate's",
      at(60, 15, block("12:00", "13:00")),
      ["13:00", "10:45"],
      ["13:15", "12:00"],
    ],
    ["the closing anchor ignores the trailing buffer", at(45, 30), ["16:15"], ["15:45"]],
    ["an appointment occupying the tail", at(45, 0, TAIL), ["15:15"], ["16:15"], "15:15"],
    ["an appointment buffer covering the tail", at(45, 60, appt("15:00", "16:00")), [], ["16:15"]],
    ["an override's close_time", { override: hours("09:00", "15:30") }, ["14:45"], ["16:15"]],
    ["a short override window", { override: hours("09:00", "09:50") }, ["09:00", "09:05"], []],
    [
      "a lunch block splitting the day",
      at(45, 0, block("12:00", "13:00")),
      ["11:15", "13:00", "16:15"],
      [],
    ],
    [
      "capacity ON with a practitioner override",
      { capacity: true, practitionerId: "prac-1", override: hours("10:00", "16:00") },
      ["15:15"],
      [],
    ],
    ["an excluded tail booking", { ...at(45, 0, TAIL), exclude: excl("appt-1") }, ["16:15"], []],
    ["a non-matching exclusion id", { ...at(45, 0, TAIL), exclude: excl("other") }, [], ["16:15"]],
    [
      "an appointment exclusion naming a timed block",
      { ...at(45, 0, block("16:00", "17:00")), exclude: excl("blk-1") },
      [],
      ["16:15"],
    ],
  ];
  it.each(cases)("%s", async (_name, opts, present, absent, last) => {
    const s = starts(await packed(opts));
    for (const t of present) expect(s).toContain(localISO(t));
    for (const t of absent) expect(s).not.toContain(localISO(t));
    if (last) expect(s[s.length - 1]).toBe(localISO(last));
  });
  it.each<[string, PackedOpts]>([
    ["a window shorter than the service", { override: hours("09:00", "09:30") }],
    ["a closed day", { day: { is_open: false, open_time: null, close_time: null } }],
    ["a full-day blockout", { blockouts: [{ starts_on: DATE, ends_on: DATE }] }],
    ["a day with no availability row", { noAvailabilityRow: true }],
    ["a fully booked day", at(45, 0, block("09:00", "17:00"))],
  ])("%s offers nothing", async (_name, opts) => {
    expect(await packed(opts)).toHaveLength(0);
  });
  it("packing does not widen a block past its end", async () => {
    const s = starts(
      await packed({ duration: 45, buffer: 30, reservations: [block("16:15", "17:00")] }),
    );
    expect(s).not.toContain(localISO("16:15"));
    expect(s.every((x) => x <= localISO("15:30"))).toBe(true);
  });
  it("capacity ON produces the same list as capacity OFF", async () => {
    const on = starts(
      await packed({ duration: 45, capacity: true, practitionerId: "prac-1" }),
    );
    expect(on).toEqual(starts(await packed({ duration: 45 })));
  });
  it("no offered slot ever overlaps any protected interval", async () => {
    const reservations = [appt("11:00", "12:00"), block("14:00", "15:00")];
    const buffer = 15;
    const duration = 45;
    const slots = await packed({ duration, buffer, reservations });
    const protectedIntervals = [
      [ms("11:00"), ms("12:00") + buffer * 60_000],
      [ms("14:00"), ms("15:00")],
    ];
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      const a = new Date(s.start).getTime();
      const b = a + duration * 60_000 + buffer * 60_000;
      for (const [cs, ce] of protectedIntervals) {
        expect(a < ce && b > cs).toBe(false);
      }
    }
  });
});
describe("DST boundary dates use the timezone authority", () => {
  const SPRING = "2026-03-08";
  it.each([SPRING, "2026-11-01"])("%s: the anchor is 45 minutes before close", async (date) => {
    const slots = await packed({ duration: 45, date });
    const last = slots[slots.length - 1];
    expect(last.end).toBe(localISO("17:00", date));
    expect(localTimeString12h(new Date(last.start), TZ)).toBe("4:15 PM");
    expect(ms("17:00", date) - new Date(last.start).getTime()).toBe(45 * 60_000);
  });
  it("an availability window spanning the spring-forward gap still packs correctly", async () => {
    const slots = await packed({ duration: 60, date: SPRING, override: hours("01:00", "05:00") });
    const last = slots[slots.length - 1];
    expect(last.end).toBe(localISO("05:00", SPRING));
    expect(ms("05:00", SPRING) - new Date(last.start).getTime()).toBe(60 * 60_000);
  });
});
describe("global invariants", () => {
  const durations = [15, 30, 37, 45, 50, 60, 90];
  const buffers = [0, 15, 30];
  const EXHAUSTIVE_SWEEP_TIMEOUT_MS = 15_000;
  it("lists are sorted, unique and inside opening hours, every duration/buffer", async () => {
    for (const duration of durations) {
      for (const buffer of buffers) {
        const slots = await packed({
          duration,
          buffer,
          reservations: [appt("11:00", "12:00"), block("14:00", "14:30")],
        });
        for (const s of slots) {
          expect(new Date(s.end).getTime()).toBeLessThanOrEqual(ms("17:00"));
          expect(new Date(s.start).getTime()).toBeGreaterThanOrEqual(ms("09:00"));
        }
        const s = starts(slots);
        expect(s).toEqual([...s].sort());
        expect(new Set(s).size).toBe(s.length);
      }
    }
  });
  it("edge packing NEVER reduces the offered count — every duration 15..300", async () => {
    for (let duration = 15; duration <= 300; duration += 1) {
      for (const buffer of [0, 15, 30]) {
        const before = await unpacked(duration, buffer);
        const after = await packed({ duration, buffer });
        expect(
          after.length,
          `duration=${duration} buffer=${buffer}: ${before.length} -> ${after.length}`,
        ).toBeGreaterThanOrEqual(before.length);
      }
    }
  }, EXHAUSTIVE_SWEEP_TIMEOUT_MS);
  it("AT MOST ONE candidate is ever suppressed — every duration 15..300", async () => {
    const reservations = [appt("11:00", "12:00")];
    for (let duration = 15; duration <= 300; duration += 1) {
      for (const buffer of [0, 30]) {
        const before = starts(await unpacked(duration, buffer, reservations));
        const after = starts(await packed({ duration, buffer, reservations }));
        const removed = before.filter((x) => !after.includes(x));
        expect(
          removed.length,
          `duration=${duration} buffer=${buffer} removed ${removed.length}`,
        ).toBeLessThanOrEqual(1);
      }
    }
  }, EXHAUSTIVE_SWEEP_TIMEOUT_MS);
  it("with reservations, the count never drops and a removed slot is replaced", async () => {
    const reservations = [appt("11:00", "12:00")];
    for (const duration of durations) {
      for (const buffer of buffers) {
        const before = starts(await unpacked(duration, buffer, reservations));
        const after = starts(await packed({ duration, buffer, reservations }));
        expect(after.length).toBeGreaterThanOrEqual(before.length);
        for (const removed of before.filter((x) => !after.includes(x))) {
          expect(after.filter((x) => x > removed).length).toBeGreaterThan(0);
          const lastEnd =
            new Date(after[after.length - 1]).getTime() + duration * 60_000;
          expect(lastEnd).toBe(ms("17:00"));
        }
      }
    }
  });
});
describe("display-vs-acceptance parity: public routes must NOT edge-pack", () => {
  const PUBLIC_BOOK = read("app/book/[slug]/actions.ts");
  const PUBLIC_RESCHEDULE = read("app/reschedule/[token]/actions.ts");
  const PUBLIC_RANGE = read("lib/booking/public-slot-range.ts");
  const SLOTS = read("lib/booking/slots.ts");
  it.each([
    ["omitted", undefined],
    ["explicitly false", { packAgainstClosingEdge: false }],
  ])("the option is OFF when %s: the day still ends at 16:00", async (_name, options) => {
    const s = starts(await unpacked(45, 0, [], options));
    expect(s[s.length - 1]).toBe(localISO("16:00"));
    expect(s).not.toContain(localISO("16:15"));
  });
  it("the generator documents the SQL-port coupling", () => {
    expect(SLOTS).toMatch(/public_booking_slot_candidates/);
    expect(SLOTS).toMatch(/not_a_public_slot/);
  });
  it("the public booking, reschedule and next-available scanners never pack", () => {
    for (const src of [PUBLIC_BOOK, PUBLIC_RESCHEDULE]) {
      expect(src).toMatch(/await getAvailableSlots\(/);
      expect(src).toMatch(/await loadPublicSlotsByDate\(/);
      expect(src).not.toMatch(/packAgainstClosingEdge|INTERNAL_SLOT_PACKING/);
    }
    expect(PUBLIC_RANGE).toMatch(/buildDaySlots\(/);
    expect(PUBLIC_RANGE).not.toMatch(/packAgainstClosingEdge|INTERNAL_SLOT_PACKING/);
  });
});
describe("internal surfaces all opt in", () => {
  it("every internal getAvailableSlots call site packs, including both move call sites", () => {
    const MOVE = read("app/(app)/calendar/move-appointment-actions.ts");
    const CALENDAR = read("app/(app)/calendar/actions.ts");
    const CLIENT_BOOKING = read("app/(app)/clients/[id]/booking-actions.ts");
    expect((MOVE.match(/getAvailableSlots\(/g) ?? []).length).toBe(2);
    for (const src of [MOVE, CALENDAR, CLIENT_BOOKING]) {
      const calls = (src.match(/getAvailableSlots\(/g) ?? []).length;
      const packs = (src.match(/INTERNAL_SLOT_PACKING/g) ?? []).length;
      expect(calls).toBeGreaterThan(0);
      expect(packs).toBe(calls + 1);
    }
  });
});
