import { localDateString, utcInstantFromLocal } from "../../booking/tz";

export const outcomes = ["completed", "cancelled", "no_show"] as const;
export type Outcome = typeof outcomes[number];
type Rates = Record<Outcome, number>;

export function lastClosedMonth(now: Date, timezone: string) {
  const endDay = localDateString(now, timezone).slice(0, 7) + "-01";
  const start = new Date(endDay + "T00:00:00Z");
  start.setUTCMonth(start.getUTCMonth() - 1);
  const startDay = start.toISOString().slice(0, 10);
  return {
    month: startDay.slice(0, 7),
    label: start.toLocaleDateString("en-CA", { month: "long", year: "numeric", timeZone: "UTC" }),
    from: utcInstantFromLocal(startDay, "00:00", timezone).toISOString(),
    until: utcInstantFromLocal(endDay, "00:00", timezone).toISOString(),
  };
}

export function networkRates(raw: string | undefined, month: string): Rates | null {
  if (!raw || raw.length > 512) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.version !== 1 || record.month !== month || Object.keys(record).length !== 5) return null;
  const { completed, cancelled, no_show } = record;
  const valid = (x: unknown): x is number =>
    typeof x === "number" && x >= 0 && x <= 100 && x % 5 === 0;
  if (!valid(completed) || !valid(cancelled) || !valid(no_show)) return null;
  return { completed, cancelled, no_show };
}

export function studioTotals(completed: number | null, cancelled: number | null, noShow: number | null) {
  const valid = (n: number | null): n is number => n !== null && Number.isSafeInteger(n) && n >= 0;
  if (!valid(completed) || !valid(cancelled) || !valid(noShow)) return null;
  const total = completed + cancelled + noShow;
  if (!Number.isSafeInteger(total)) return null;
  return { counts: { completed, cancelled, no_show: noShow }, total };
}

export type BenchmarkReport = {
  label: string;
  studio: ReturnType<typeof studioTotals>;
  network: Rates | null;
};
