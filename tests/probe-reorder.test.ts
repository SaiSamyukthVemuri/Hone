import { describe, expect, it } from "vitest";
import { planProbeReorder, type ProbeForecast } from "../lib/inventory/probe-reorder";

const lot = {
  studioId: "studio", probeKey: "f3", id: "a", lotNumber: "123", expiryDate: null,
  dateDiscarded: null, remainingUnits: 3,
};

const input: ProbeForecast = {
  studioId: "studio", probeKey: "f3", today: "2026-12-31", lots: [lot],
  recentDailyUsage: [2, 2], bookedUnitsByDay: [1, 1, 2, 5], leadDays: 2, packSize: 4,
};

describe("probe reordering", () => {
  it("separates shortages before delivery and rounds later demand to packs", () => {
    expect(planProbeReorder(input)).toEqual({
      status: "forecast", onHand: 3, demand: 9, urgentUnits: 1, reorderPacks: 2,
    });
  });

  it("uses the soonest expiry first, including the expiry day, without changing counts", () => {
    const expiring = { ...lot, id: "b", remainingUnits: 9, expiryDate: input.today };
    const plan = planProbeReorder({ ...input, lots: [lot, expiring] });
    expect(plan).toEqual({
      status: "forecast", onHand: 12, demand: 9, urgentUnits: 0, reorderPacks: 1,
    });
    expect(expiring.remainingUnits).toBe(9);
    expect(lot.remainingUnits).toBe(3);
  });

  it("excludes closed lots even when their counts are unknown", () => {
    const closed = { ...lot, remainingUnits: null };
    expect(planProbeReorder({ ...input, lots: [
      { ...closed, expiryDate: "2026-12-30" },
      { ...closed, id: "b", usedUpOn: input.today },
      { ...closed, id: "c", dateDiscarded: input.today },
    ] })).toMatchObject({ onHand: 0, urgentUnits: 4 });
    expect(planProbeReorder({ ...input, lots: [closed] })).toEqual({ status: "verify-stock" });
  });

  it("distinguishes missing history from fractional daily use", () => {
    const quiet = { ...input, bookedUnitsByDay: [0, 0, 0, 0] };
    expect(planProbeReorder({ ...quiet, recentDailyUsage: [0, 1] })).toMatchObject({ demand: 2 });
    expect(planProbeReorder({ ...input, recentDailyUsage: [] })).toMatchObject({
      status: "bookings-only", demand: 9, urgentUnits: 0,
    });
  });

  it("rejects mixed scopes, duplicate lots, invalid dates and unusable quantities", () => {
    const invalid: Partial<ProbeForecast>[] = [
      { lots: [lot, lot] }, { lots: [{ ...lot, studioId: "other" }] },
      { lots: [{ ...lot, probeKey: "f4" }] }, { lots: [{ ...lot, expiryDate: "2027-02-29" }] },
      { lots: [{ ...lot, remainingUnits: -1 }] }, { packSize: 0 }, { leadDays: 4 },
      { recentDailyUsage: [NaN] }, { bookedUnitsByDay: [1, 2, 0.5] },
    ];
    for (const patch of invalid) expect(() => planProbeReorder({ ...input, ...patch })).toThrow();
  });
});
