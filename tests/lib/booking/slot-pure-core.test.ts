import { describe, expect, it } from "vitest";

import {
  buildDaySlots,
  getAvailableSlots,
  pickDayWindow,
  protectedIntervals,
  INTERNAL_SLOT_PACKING,
  type ReservationRow,
  type Slot,
} from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const DATE = "2026-07-06";
const at = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
const ms = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).getTime();
const starts = (slots: ReadonlyArray<Slot>) => slots.map((s) => s.start);

const reservation = (
  from: string,
  to: string,
  source_kind: string,
  source_id = `${source_kind}-${from}`,
): ReservationRow => ({
  starts_at: at(from),
  ends_at: at(to),
  source_kind,
  source_id,
});

function mockSupabase(d: {
  blockouts?: unknown[];
  override?: unknown | null;
  defaultRow?: unknown | null;
  reservations?: ReservationRow[];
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

const studioRow = (buffer: number) => ({
  id: "s1",
  timezone: TZ,
  default_appointment_duration_minutes: 60,
  buffer_minutes: buffer,
});

const OPEN_9_17 = { is_open: true, open_time: "09:00:00", close_time: "17:00:00" };

describe("pickDayWindow", () => {
  const DEFAULT_OPEN = { is_open: true, open_time: "09:00:00", close_time: "17:00:00" };
  const OVERRIDE_LATE = { is_open: true, open_time: "12:00:00", close_time: "16:00:00" };

  it("prefers a dated override over the weekly default", () => {
    expect(pickDayWindow(OVERRIDE_LATE, DEFAULT_OPEN)).toEqual({
      isOpen: true,
      openTime: "12:00",
      closeTime: "16:00",
    });
  });

  it("lets an override CLOSE a day the weekly default opens", () => {
    expect(
      pickDayWindow({ is_open: false, open_time: null, close_time: null }, DEFAULT_OPEN),
    ).toEqual({ isOpen: false, openTime: null, closeTime: null });
  });

  it("falls back to the weekly default when no override exists", () => {
    expect(pickDayWindow(null, DEFAULT_OPEN).openTime).toBe("09:00");
    expect(pickDayWindow(undefined, DEFAULT_OPEN).openTime).toBe("09:00");
  });

  it("is closed when neither row exists", () => {
    expect(pickDayWindow(null, null)).toEqual({
      isOpen: false,
      openTime: null,
      closeTime: null,
    });
  });

  it("trims the seconds a postgres time column carries", () => {
    expect(pickDayWindow(null, DEFAULT_OPEN).closeTime).toBe("17:00");
  });
});

describe("protectedIntervals", () => {
  it("extends an APPOINTMENT by the current studio buffer", () => {
    const [i] = protectedIntervals([reservation("13:00", "14:00", "appointment")], 30);
    expect(i.start).toBe(ms("13:00"));
    expect(i.end).toBe(ms("14:30"));
    expect(i.sourceKind).toBe("appointment");
  });

  it("does NOT extend a block, a break or a blockout", () => {
    for (const kind of ["timed_block", "recurring_break_occurrence", "full_day_blockout"]) {
      const [i] = protectedIntervals([reservation("13:00", "14:00", kind)], 30);
      expect(i.end, kind).toBe(ms("14:00"));
    }
  });

  it("carries the buffer through as zero when the studio has none", () => {
    const [i] = protectedIntervals([reservation("13:00", "14:00", "appointment")], 0);
    expect(i.end).toBe(ms("14:00"));
  });

  it("clamps a negative buffer rather than pulling the protected end backwards", () => {
    const [i] = protectedIntervals([reservation("13:00", "14:00", "appointment")], -30);
    expect(i.end).toBe(ms("14:00"));
  });

  it("excludes ONLY the exact (kind, id) pair being moved", () => {
    const moving = reservation("13:00", "14:00", "appointment", "A");
    const other = reservation("15:00", "16:00", "appointment", "B");
    const block = reservation("13:00", "14:00", "timed_block", "A");
    const kept = protectedIntervals([moving, other, block], 30, {
      sourceKind: "appointment",
      sourceId: "A",
    });
    expect(kept.map((i) => i.sourceKind).sort()).toEqual(["appointment", "timed_block"]);
    expect(kept.some((i) => i.sourceKind === "appointment" && i.end === ms("16:30"))).toBe(true);
  });

  it("excludes nothing when no exclusion is supplied", () => {
    expect(protectedIntervals([reservation("13:00", "14:00", "appointment", "A")], 30)).toHaveLength(1);
  });
});

describe("buildDaySlots", () => {
  const day = (over: Partial<Parameters<typeof buildDaySlots>[0]> = {}) =>
    buildDaySlots({
      dateStr: DATE,
      tz: TZ,
      duration: 60,
      buffer: 30,
      openTime: "09:00",
      closeTime: "17:00",
      reservations: [],
      ...over,
    });

  it("anchors the first candidate on the opening time", () => {
    expect(starts(day())[0]).toBe(at("09:00"));
  });

  it("anchors immediately after a reservation's PROTECTED end, not its actual end", () => {
    const slots = starts(day({ reservations: [reservation("09:00", "11:00", "appointment")] }));
    expect(slots).toContain(at("11:30"));
    expect(slots).not.toContain(at("11:00"));
  });

  it("offers a backward-packed candidate that ends exactly where a reservation begins", () => {
    const slots = starts(day({ reservations: [reservation("14:00", "15:00", "timed_block")] }));
    expect(slots).toContain(at("12:30"));
  });

  it("never offers a candidate whose service would run past closing time", () => {
    for (const s of day({ duration: 90 })) {
      expect(new Date(s.end).getTime()).toBeLessThanOrEqual(ms("17:00"));
    }
  });

  it("packs the closing edge only when the internal option asks for it", () => {
    const withoutPacking = starts(day({ duration: 45 }));
    const withPacking = starts(day({ duration: 45, options: INTERNAL_SLOT_PACKING }));
    expect(withoutPacking).not.toContain(at("16:15"));
    expect(withPacking).toContain(at("16:15"));
  });

  it("returns nothing when the window cannot hold one service", () => {
    expect(day({ openTime: "09:00", closeTime: "09:30", duration: 60 })).toEqual([]);
  });

  it("honours the move-exclusion so an appointment does not block its own move", () => {
    const own = reservation("13:00", "14:00", "appointment", "SELF");
    expect(starts(day({ reservations: [own] }))).not.toContain(at("13:00"));
    expect(
      starts(
        day({
          reservations: [own],
          excludeReservation: { sourceKind: "appointment", sourceId: "SELF" },
        }),
      ),
    ).toContain(at("13:00"));
  });
});

describe("getAvailableSlots composes the pure core", () => {
  const SCENARIOS: Array<{
    name: string;
    buffer: number;
    duration: number;
    reservations: ReservationRow[];
    options?: typeof INTERNAL_SLOT_PACKING;
  }> = [
    { name: "empty day", buffer: 30, duration: 60, reservations: [] },
    { name: "no buffer", buffer: 0, duration: 45, reservations: [] },
    {
      name: "one appointment",
      buffer: 30,
      duration: 60,
      reservations: [reservation("11:00", "12:00", "appointment")],
    },
    {
      name: "appointment + block + break",
      buffer: 15,
      duration: 30,
      reservations: [
        reservation("09:30", "10:30", "appointment"),
        reservation("12:00", "13:00", "timed_block"),
        reservation("15:00", "15:30", "recurring_break_occurrence"),
      ],
    },
    {
      name: "internal closing-edge packing",
      buffer: 15,
      duration: 45,
      reservations: [reservation("09:00", "12:00", "appointment")],
      options: INTERNAL_SLOT_PACKING,
    },
  ];

  for (const s of SCENARIOS) {
    it(`matches buildDaySlots on the same inputs — ${s.name}`, async () => {
      const loaded = await getAvailableSlots(
        mockSupabase({ defaultRow: OPEN_9_17, reservations: s.reservations }),
        studioRow(s.buffer),
        DATE,
        s.duration,
        undefined,
        undefined,
        s.options,
      );
      const pure = buildDaySlots({
        dateStr: DATE,
        tz: TZ,
        duration: s.duration,
        buffer: s.buffer,
        openTime: "09:00",
        closeTime: "17:00",
        reservations: s.reservations,
        options: s.options,
      });
      expect(starts(loaded)).toEqual(starts(pure));
      expect(loaded.length).toBeGreaterThan(0);
    });
  }

  it("CONTROL: the comparison can fail — a different reservation set diverges", async () => {
    const loaded = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_9_17,
        reservations: [reservation("11:00", "12:00", "appointment")],
      }),
      studioRow(30),
      DATE,
      60,
    );
    const pure = buildDaySlots({
      dateStr: DATE,
      tz: TZ,
      duration: 60,
      buffer: 30,
      openTime: "09:00",
      closeTime: "17:00",
      reservations: [],
    });
    expect(starts(loaded)).not.toEqual(starts(pure));
  });

  it("CONTROL: the loader's buffer really flows into protectedIntervals", async () => {
    const asAppointment = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_9_17,
        reservations: [reservation("11:00", "12:00", "appointment")],
      }),
      studioRow(30),
      DATE,
      60,
    );
    const asBlock = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_9_17,
        reservations: [reservation("11:00", "12:00", "timed_block")],
      }),
      studioRow(30),
      DATE,
      60,
    );
    expect(starts(asAppointment)).toContain(at("12:30"));
    expect(starts(asBlock)).toContain(at("12:00"));
    expect(starts(asAppointment)).not.toEqual(starts(asBlock));
  });

  it("CONTROL: a closed override closes the day through the loader", async () => {
    const closed = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_9_17,
        override: { is_open: false, open_time: null, close_time: null },
      }),
      studioRow(30),
      DATE,
      60,
    );
    expect(closed).toEqual([]);

    const shortened = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_9_17,
        override: { is_open: true, open_time: "12:00:00", close_time: "14:00:00" },
      }),
      studioRow(30),
      DATE,
      60,
    );
    expect(starts(shortened)[0]).toBe(at("12:00"));
    for (const s of shortened) {
      expect(new Date(s.end).getTime()).toBeLessThanOrEqual(ms("14:00"));
    }
  });
});

describe("midnight buffer spill (fixed at the loader's window)", () => {
  it("the CORE excludes 00:00 once the previous day's reservation is supplied", () => {
    const prevDay = buildDaySlots({
      dateStr: DATE,
      tz: TZ,
      duration: 60,
      buffer: 30,
      openTime: "00:00",
      closeTime: "08:00",
      reservations: [
        {
          starts_at: utcInstantFromLocal("2026-07-05", "23:00", TZ).toISOString(),
          ends_at: utcInstantFromLocal("2026-07-05", "23:50", TZ).toISOString(),
          source_kind: "appointment",
          source_id: "appt-prev",
        },
      ],
    });
    expect(starts(prevDay)).not.toContain(at("00:00"));
    expect(starts(prevDay)[0]).toBe(at("00:20"));
  });

  it("with the reservation ABSENT the core still offers 00:00, as it must", () => {
    const empty = buildDaySlots({
      dateStr: DATE,
      tz: TZ,
      duration: 60,
      buffer: 30,
      openTime: "00:00",
      closeTime: "08:00",
      reservations: [],
    });
    expect(starts(empty)).toContain(at("00:00"));
  });
});
