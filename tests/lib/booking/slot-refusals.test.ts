import { describe, expect, it, vi } from "vitest";
import { evaluateDaySlots, INTERNAL_SLOT_PACKING, type DaySlotInput, type ReservationRow } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { forAll, type Rand } from "@/tests/helpers/mini-pbt";
import { BUFFERS, DATES, DURATIONS, ZONES, offerable, slotInput, type SlotCase } from "./slot-spec";

vi.setConfig({ testTimeout: 60_000 });

const TZ = "America/Toronto";
const DATE = "2027-06-15";
const ms = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).getTime();
const booked = (from: string, to: string, source_kind = "appointment"): ReservationRow => ({
  starts_at: new Date(ms(from)).toISOString(), ends_at: new Date(ms(to)).toISOString(), source_kind, source_id: `secret-${from}`,
});
const day = (over: Partial<DaySlotInput> = {}) => evaluateDaySlots({
  dateStr: DATE, tz: TZ, duration: 45, buffer: 15, openTime: "09:00", closeTime: "17:00", reservations: [], options: INTERNAL_SLOT_PACKING, ...over,
});
const kinds = (over: Partial<DaySlotInput>, at: string) => day(over).refusalsAt(ms(at)).map((r) => r.kind);

const slotCase = (r: Rand): SlotCase => ({
  tz: r.pick(ZONES), date: r.pick(DATES), openHalfHours: r.int(0, 30), lengthHalfHours: r.int(1, 24),
  duration: r.pick(DURATIONS), buffer: r.pick(BUFFERS), pack: r.bool(),
  reservations: r.array(0, 5, () => ({ offsetMin: r.int(0, 160) * 5, lengthMin: r.int(3, 24) * 5, appointment: r.int(0, 3) > 0 })),
  exclude: 0,
});

describe("why the booking engine refuses a start", () => {
  it("gives no reason exactly for the starts it offers, and a reason for every other start", () => forAll(200, slotCase, (c) => {
    const input = slotInput(c);
    const evaluated = evaluateDaySlots(input);
    const offered = new Set(evaluated.slots.map((s) => Date.parse(s.start)));
    for (let t = input.openMs - 60 * 60_000; t <= input.closeMs + 60 * 60_000; t += 5 * 60_000) {
      const refusals = evaluated.refusalsAt(t);
      expect(refusals.length === 0, new Date(t).toISOString()).toBe(offered.has(t));
      if (!offered.has(t)) expect(refusals.every((r) => r.kind === "start_not_offered" || r.kind === "short_gap_before_closing")).toBe(offerable(input, input.reservations, t));
      for (const r of refusals) {
        if (r.kind !== "short_gap_before_closing") continue;
        expect(refusals).toHaveLength(1);
        expect(offered.has(r.closingStart)).toBe(true);
        expect(r.closingStart + c.duration * 60_000).toBe(input.closeMs);
        expect(r.closingStart - t).toBeLessThan(c.duration * 60_000);
      }
    }
    for (const t of offered) expect(evaluated.refusalsAt(t)).toEqual([]);
  }));

  it("names the edge of the working day", () => {
    expect(day().refusalsAt(ms("08:30"))).toEqual([{ kind: "before_opening", openTime: "09:00" }]);
    expect(day().refusalsAt(ms("16:30"))).toEqual([{ kind: "past_closing", closeTime: "17:00" }]);
  });

  it("tells an overlap from the clear time kept on either side of it", () => {
    const over = { reservations: [booked("12:00", "13:00")] };
    const conflict = (at: string) => day(over).refusalsAt(ms(at))[0];
    expect(conflict("12:30")).toMatchObject({ kind: "busy", cause: "overlap", sourceKind: "appointment", start: ms("12:00"), end: ms("13:00"), clearFrom: ms("13:15") });
    expect(conflict("13:05")).toMatchObject({ kind: "busy", cause: "clear_time_after" });
    expect(conflict("11:10")).toMatchObject({ kind: "busy", cause: "clear_time_before" });
    expect(kinds(over, "13:15")).toEqual([]);
  });

  it("keeps no clear time after blocked time, as the engine does", () => {
    const over = { reservations: [booked("12:00", "13:00", "timed_block")] };
    expect(kinds(over, "13:00")).toEqual([]);
    expect(day(over).refusalsAt(ms("12:30"))[0]).toMatchObject({ sourceKind: "timed_block", clearFrom: ms("13:00") });
  });

  it("reports every reason that applies, not only the first", () => {
    expect(kinds({ reservations: [booked("16:00", "17:00")] }, "16:30")).toEqual(["past_closing", "busy"]);
  });

  it("says so when nothing is in the way but the start is not one it offers", () => {
    expect(day().refusalsAt(ms("10:10"))).toEqual([{ kind: "start_not_offered", openTime: "09:00" }]);
    expect(day().refusalsAt(ms("12:30"))).toEqual([{ kind: "start_not_offered", openTime: "09:00" }]);
  });

  it("gives the short gap as the reason only for the one hourly start it drops near closing", () => {
    const every5 = Array.from({ length: 96 }, (_, i) => ms("09:00") + i * 5 * 60_000);
    const dropped = every5.filter((t) => day().refusalsAt(t).some((r) => r.kind === "short_gap_before_closing"));
    expect(dropped).toEqual([ms("16:00")]);
    expect(day().refusalsAt(ms("16:00"))).toEqual([{ kind: "short_gap_before_closing", closingStart: ms("16:15") }]);
  });

  it("never carries the id of the appointment in the way", () => {
    expect(JSON.stringify(day({ reservations: [booked("12:00", "13:00")] }).refusalsAt(ms("12:30")))).not.toContain("secret");
  });
});
