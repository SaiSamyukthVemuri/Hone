import { isDay, isUuid } from "./input";
import { addDays } from "./status";

export type MonthEndFilter = { from: string; to: string; payer: string | null; practitioner: string | null };
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const LONGEST_DAYS = 366;

export function monthOf(day: string): { from: string; to: string } {
  const from = `${day.slice(0, 7)}-01`;
  return { from, to: addDays(`${addDays(from, 31).slice(0, 7)}-01`, -1) };
}
// Constraint: the default is last month, because a month is billed once it is over.
export function monthEndFilter(params: Record<string, string | string[] | undefined>, today: string): MonthEndFilter {
  const from = one(params.from), to = one(params.to), payer = one(params.payer), practitioner = one(params.practitioner);
  const range = isDay(from) && isDay(to) && from <= to && to <= addDays(from, LONGEST_DAYS) ? { from, to } : monthOf(addDays(`${today.slice(0, 7)}-01`, -1));
  return { ...range, payer: isUuid(payer) ? payer : null, practitioner: isUuid(practitioner) ? practitioner : null };
}
export function filterQuery(f: MonthEndFilter): string {
  const q = new URLSearchParams({ from: f.from, to: f.to });
  if (f.payer) q.set("payer", f.payer);
  if (f.practitioner) q.set("practitioner", f.practitioner);
  return q.toString();
}
