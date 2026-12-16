import { describe, expect, it } from "vitest";
import { buildDaySlots, type ReservationRow } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";

// A booking that ends a minute or two off the 15-minute grid creates a slot candidate at that odd minute.
// Near closing time that candidate must still finish by close. The existing suite only offered grid-aligned
// candidates near close, so an off-by-one-minute closing check passed it.

const TZ = "America/Toronto";
const DATE = "2026-07-06";
const at = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
const booking = (from: string, to: string): ReservationRow => ({ starts_at: at(from), ends_at: at(to), source_kind: "appointment", source_id: `${from}-${to}` });
const starts = (reservations: ReservationRow[], duration = 60, pack = false) =>
  buildDaySlots({
    dateStr: DATE, tz: TZ, duration, buffer: 0, openTime: "09:00", closeTime: "17:00", reservations,
    options: pack ? { packAgainstClosingEdge: true } : undefined,
  }).map((s) => s.start);

describe("slots near closing time", () => {
  it("a slot that would end one minute after closing is not offered", () => {
    expect(starts([booking("09:00", "16:01")])).not.toContain(at("16:01"));
    expect(starts([booking("09:00", "16:01")], 60, true)).not.toContain(at("16:01"));
  });

  it("a slot that would end two minutes after closing is not offered", () => {
    expect(starts([booking("09:00", "16:02")])).not.toContain(at("16:02"));
  });

  it("a slot that ends exactly at closing is offered", () => {
    expect(starts([booking("09:00", "16:00")])).toContain(at("16:00"));
  });

  it("a slot at an odd minute that ends a minute before closing is offered", () => {
    expect(starts([booking("09:00", "15:59")])).toContain(at("15:59"));
  });

  it("with a booking ending a minute too late for any slot, the day offers nothing after it", () => {
    expect(starts([booking("09:00", "16:01")])).toEqual([]);
  });
});
