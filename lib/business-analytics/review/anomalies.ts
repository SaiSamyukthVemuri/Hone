import { daysInMonth, isRealLocalDate } from "../period";

export type ReviewMonth = {
  month: string;
  bookings: number;
  cancelled: number;
  refundedCents: number | null;
  collectedCents: number | null;
};

type Measure = {
  key: "bookings" | "cancellations" | "refunds" | "collections";
  unit: "count" | "percent" | "cents";
};

export type Anomaly = Measure & (
  | { state: "unavailable"; actual: null; usual: null }
  | { state: "low" | "usual" | "high"; actual: number; usual: number }
);

const minimumBookings = 10;

function cancellationCount({ cancelled, bookings }: ReviewMonth) {
  if (bookings < minimumBookings || !Number.isSafeInteger(cancelled) || cancelled < 0 || cancelled > bookings) return null;
  return cancelled;
}

const measures: (Measure & { floor: number; read: (row: ReviewMonth) => number | null })[] = [
  { key: "bookings", unit: "count", floor: 5, read: (row) => row.bookings },
  { key: "cancellations", unit: "percent", floor: 5, read: cancellationCount },
  { key: "refunds", unit: "cents", floor: 5_000, read: (row) => row.refundedCents },
  { key: "collections", unit: "cents", floor: 10_000, read: (row) => row.collectedCents },
];

const magnitude = (n: bigint) => n < 0n ? -n : n;

function medianOfSix(values: bigint[]) {
  const sorted = [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  return (sorted[2] + sorted[3]) / 2n;
}

function roundUnits(value: bigint, scale: bigint) {
  const whole = value / scale;
  const twiceRemainder = (value % scale) * 2n;
  return Number(twiceRemainder >= scale ? whole + 1n : twiceRemainder < -scale ? whole - 1n : whole);
}

export function detectAnomalies(months: readonly ReviewMonth[]): Anomaly[] {
  const recent = months.slice(-7);
  const days: number[] = [];
  let previous: number | undefined;
  for (const row of recent) {
    if (!isRealLocalDate(row.month + "-01") || !Number.isSafeInteger(row.bookings) || row.bookings < 0) break;
    const [year, month] = row.month.split("-").map(Number);
    const index = year * 12 + month;
    if (previous !== undefined && index !== previous + 1) break;
    previous = index;
    days.push(daysInMonth(year, month));
  }
  const history = recent.slice(0, 6);
  const latest = recent[6];
  const complete = days.length === 7 && history.every((row) => row.bookings >= minimumBookings);
  return measures.map(({ key, unit, floor, read }): Anomaly => {
    const unknown: Anomaly = { key, unit, state: "unavailable", actual: null, usual: null };
    if (!complete) return unknown;

    const values = recent.map(read);
    if (!values.every((v): v is number => v !== null)) return unknown;
    if (!values.every(Number.isSafeInteger)) return unknown;
    if (key === "refunds" && values.some((v) => v < 0)) return unknown;

    const percent = unit === "percent";
    const divisors = percent ? recent.map(row => row.bookings) : days;
    const medianAndQuarterFactor = 8n;
    const scale = divisors.reduce((product, n) => product * BigInt(n), medianAndQuarterFactor);
    const multiplier = percent ? 100n : BigInt(days[6]);
    const normalized = values.map((value, i) => BigInt(value) * multiplier * (scale / BigInt(divisors[i])));
    const baseline = normalized.slice(0, 6);
    const expected = medianOfSix(baseline);
    const mad = medianOfSix(baseline.map(v => magnitude(v - expected)));
    const threeCancellations = percent ? 300n * scale / BigInt(latest.bookings) : 0n;
    const delta = normalized[6] - expected;
    const material = [BigInt(floor) * scale, magnitude(expected) / 4n, 3n * mad, threeCancellations]
      .every(limit => magnitude(delta) >= limit);
    const state = !material ? "usual" : delta > 0n ? "high" : "low";
    const actual = percent ? 100 * values[6] / latest.bookings : values[6];
    const usual = percent ? Number(expected) / Number(scale) : roundUnits(expected, scale);
    if (unit !== "percent" && !Number.isSafeInteger(usual)) return unknown;
    return { key, unit, state, actual, usual };
  });
}
