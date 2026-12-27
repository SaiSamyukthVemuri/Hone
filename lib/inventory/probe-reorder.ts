import type { ProbeLotInventoryRow } from "../record-keeping/probe-lot-inventory";

type CountedLot = Pick<
  ProbeLotInventoryRow,
  "id" | "probeKey" | "expiryDate" | "dateDiscarded" | "usedUpOn" | "lotNumber"
> & {
  studioId: string;
  remainingUnits: number | null;
};

export type ProbeForecast = {
  studioId: string;
  probeKey: string;
  today: string;
  lots: readonly CountedLot[];
  recentDailyUsage: readonly number[];
  /** Starts today in the studio's local calendar. Include at least one day after delivery. */
  bookedUnitsByDay: readonly number[];
  leadDays: number;
  packSize: number;
};

function calendarDay(date: string): number {
  const time = Date.parse(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(time)
      || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError("Expected a valid calendar date");
  }
  return time / 86_400_000;
}

function units(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Expected whole units");
  return n;
}

/** Advisory only. The caller supplies a single authorized studio and probe's demand. */
export function planProbeReorder(input: ProbeForecast) {
  const { studioId, probeKey, lots, leadDays, packSize, recentDailyUsage, bookedUnitsByDay } = input;
  const today = calendarDay(input.today);
  if (!studioId.trim() || !probeKey.trim() || !units(packSize) || units(leadDays) >= bookedUnitsByDay.length) {
    throw new RangeError("Supply a studio, probe, positive pack size and a forecast through delivery");
  }

  const seen = new Set<string>();
  const stock: { expires: number; remaining: number }[] = [];
  let onHand = 0;
  for (const lot of lots) {
    if (lot.studioId !== studioId || lot.probeKey !== probeKey) throw new Error("Lot outside forecast scope");
    if (!lot.id.trim() || seen.has(lot.id)) throw new Error("Missing or duplicate lot ID");
    seen.add(lot.id);
    if (lot.dateDiscarded != null || lot.usedUpOn != null) continue;
    const expires = lot.expiryDate === null ? Infinity : calendarDay(lot.expiryDate) - today;
    if (expires < 0) continue;
    if (lot.remainingUnits == null || !lot.lotNumber.trim()) return { status: "verify-stock" } as const;
    onHand = units(onHand + units(lot.remainingUnits));
    stock.push({ expires, remaining: lot.remainingUnits });
  }
  stock.sort((a, b) => a.expires - b.expires);

  const consumed = recentDailyUsage.reduce((sum, n) => units(sum + units(n)), 0);
  let booked = 0;
  let demand = 0;
  let firstLot = 0;
  let urgentUnits = 0;
  let reorderUnits = 0;
  for (const [day, count] of bookedUnitsByDay.entries()) {
    booked = units(booked + units(count));
    // Bookings are a floor on cumulative demand, since history already includes appointments.
    const expected = recentDailyUsage.length
      ? Math.ceil(units(consumed * (day + 1)) / recentDailyUsage.length)
      : 0;
    const target = Math.max(expected, booked);
    let needed = target - demand;
    demand = target;
    while (needed && firstLot < stock.length) {
      const lot = stock[firstLot];
      if (lot.expires < day || !lot.remaining) {
        firstLot++;
        continue;
      }
      const take = Math.min(lot.remaining, needed);
      lot.remaining -= take;
      needed -= take;
    }
    if (day < leadDays) urgentUnits += needed;
    else reorderUnits += needed;
  }
  return {
    status: recentDailyUsage.length ? "forecast" : "bookings-only",
    onHand,
    demand,
    urgentUnits,
    reorderPacks: Math.ceil(reorderUnits / packSize),
  } as const;
}
