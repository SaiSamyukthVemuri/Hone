/**
 * The LAST day texts are sent under the grace, for "through {last day}" (Privacy addendum O.2 note 2: one meaning on every surface). UNTIL
 * is exclusive, so this is the studio-local calendar day before UNTIL's local day: a calendar step, not 24 hours, so a DST change cannot
 * move it. It never names a day on which texts stop. Copy only: the grace config and its end are unchanged.
 */
export function formatGraceLastDay(until: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(until);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const lastDay = new Date(Date.UTC(n("year"), n("month") - 1, n("day") - 1, 12));
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }).format(lastDay);
}
