import { parsePaymentCurrency, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { addDays } from "@/lib/booking/tz";
import { isRealLocalDate } from "../period";

type Scope = { studioId: string; currency: PaymentCurrency };
type Range = { low: number; typical: number; high: number };
type Scenario = { days: 30 | 90; minutes: Range | null; value: Range | null };
type Visit = { date: string; serviceId: string | null; minutes: number | null; status: string };

export type ForecastSnapshot = Scope & {
  version: 1;
  issuedOn: string;
  prices: [string, number | null][];
  scenarios: Scenario[];
};

export type Comparison = Range & { actual: number; delta: number; inRange: boolean; errorPercent: number | null };
export type ForecastScore = {
  issuedOn: string;
  days: 30 | 90;
  through: string;
  state: "pending" | "unresolved" | "closed";
  minutes: Comparison | null;
  value: Comparison | null;
};

function fields(x: unknown, keys: string[]): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x)
    && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}

function id(x: unknown): x is string {
  return typeof x === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
}

function quantity(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}

function range(x: unknown): x is Range {
  return fields(x, ["low", "typical", "high"]) && quantity(x.low) && quantity(x.typical)
    && quantity(x.high) && x.low <= x.typical && x.typical <= x.high;
}

export function validSnapshot(x: unknown): x is ForecastSnapshot {
  if (!fields(x, ["version", "studioId", "currency", "issuedOn", "prices", "scenarios"]) ||
      x.version !== 1 || !id(x.studioId) || !parsePaymentCurrency(x.currency) || !isRealLocalDate(x.issuedOn) ||
      !Array.isArray(x.prices) || x.prices.length > 1000 ||
      !Array.isArray(x.scenarios) || x.scenarios.length !== 2) return false;
  const seen = new Set<string>();
  for (const pair of x.prices) {
    if (!Array.isArray(pair) || pair.length !== 2 || !id(pair[0]) || seen.has(pair[0])
        || (pair[1] !== null && !quantity(pair[1]))) return false;
    seen.add(pair[0]);
  }
  const scenarios: unknown[] = x.scenarios;
  return [30, 90].every((days, index) => {
    const s = scenarios[index];
    return fields(s, ["days", "minutes", "value"]) && s.days === days && range(s.minutes)
      && (s.value === null || range(s.value));
  });
}

export function forecastSnapshot(input: Scope & {
  issuedOn: string;
  prices: ReadonlyMap<string, number | null>;
  scenarios: readonly Scenario[];
}): ForecastSnapshot | null {
  const copy = (r: Range | null) => r && { low: r.low, typical: r.typical, high: r.high };
  const snapshot = {
    version: 1, studioId: input.studioId, currency: input.currency, issuedOn: input.issuedOn,
    prices: Array.from(input.prices),
    scenarios: input.scenarios.map(({ days, minutes, value }) => ({ days, minutes: copy(minutes), value: copy(value) })),
  };
  return validSnapshot(snapshot) ? snapshot : null;
}

function compare(expected: Range | null, actual: number | null): Comparison | null {
  if (!expected || !quantity(actual)) return null;
  const delta = actual - expected.typical;
  return {
    ...expected, actual, delta, inRange: actual >= expected.low && actual <= expected.high,
    errorPercent: actual === 0 ? null : Math.abs(delta) / actual * 100,
  };
}

function evaluate(snapshot: ForecastSnapshot, today: string, visits: readonly Visit[]): ForecastScore[] {
  const { issuedOn } = snapshot;
  const prices = new Map(snapshot.prices);
  return snapshot.scenarios.map(({ days, minutes, value }): ForecastScore => {
    const through = addDays(issuedOn, days);
    const empty = { issuedOn, days, through, minutes: null, value: null };
    if (through >= today) return { ...empty, state: "pending" };
    let duration: number | null = 0;
    let cents: number | null = 0;
    for (const visit of visits) {
      if (visit.date <= issuedOn || visit.date > through) continue;
      if (visit.status === "cancelled" || visit.status === "no_show") continue;
      if (visit.status !== "completed") return { ...empty, state: "unresolved" };
      const price = visit.serviceId ? prices.get(visit.serviceId) : null;
      cents = cents !== null && quantity(price) ? cents + price : null;
      duration = duration !== null && quantity(visit.minutes) && visit.minutes > 0 ? duration + visit.minutes : null;
    }
    return { issuedOn, days, through, state: "closed", minutes: compare(minutes, duration), value: compare(value, cents) };
  });
}

export function scoreForecasts(
  raw: unknown,
  context: Scope & { today: string },
  visits: readonly Visit[],
): ForecastScore[] | null {
  const batch: unknown[] = Array.isArray(raw) ? raw : [raw];
  if (!batch.length || batch.length > 36 || !isRealLocalDate(context.today) ||
      visits.some(v => !isRealLocalDate(v.date))) return null;
  const snapshots = new Map<string, ForecastSnapshot>();
  for (const s of batch) {
    if (!validSnapshot(s) || s.studioId !== context.studioId || s.currency !== context.currency ||
        s.issuedOn > context.today || snapshots.has(s.issuedOn)) return null;
    snapshots.set(s.issuedOn, s);
  }
  return [...snapshots.values()].sort((a, b) => b.issuedOn.localeCompare(a.issuedOn))
    .flatMap(snapshot => evaluate(snapshot, context.today, visits));
}
