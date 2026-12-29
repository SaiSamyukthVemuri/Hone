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

function cancellationRate({ cancelled, bookings }: ReviewMonth) {
  if (bookings < minimumBookings || !Number.isSafeInteger(cancelled) || cancelled < 0 || cancelled > bookings) return null;
  return 100 * cancelled / bookings;
}

const measures: (Measure & { floor: number; read: (row: ReviewMonth) => number | null })[] = [
  { key: "bookings", unit: "count", floor: 5, read: (row) => row.bookings },
  { key: "cancellations", unit: "percent", floor: 5, read: cancellationRate },
  { key: "refunds", unit: "cents", floor: 5_000, read: (row) => row.refundedCents },
  { key: "collections", unit: "cents", floor: 10_000, read: (row) => row.collectedCents },
];

function medianOfSix(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[2] + sorted[3]) / 2;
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
    if (unit !== "percent" && !values.every(Number.isSafeInteger)) return unknown;
    if (key === "refunds" && values.some((v) => v < 0)) return unknown;

    const baseline = history.map((_, i) => unit === "percent" ? values[i] : values[i] / days[i] * days[6]);
    const actual = values[6];
    const expected = medianOfSix(baseline);
    const mad = medianOfSix(baseline.map((v) => Math.abs(v - expected)));
    const threeCancellations = unit === "percent" ? 100 * 3 / latest.bookings : 0;
    const limit = Math.max(floor, Math.abs(expected) / 4, 3 * mad, threeCancellations);
    const delta = actual - expected;
    const state = Math.abs(delta) < limit ? "usual" : delta > 0 ? "high" : "low";
    const usual = unit === "percent" ? expected : Math.round(expected);
    if (unit !== "percent" && !Number.isSafeInteger(usual)) return unknown;
    return { key, unit, state, actual, usual };
  });
}
