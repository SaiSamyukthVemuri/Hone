export function formatGraceLastDay(until: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(until);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const lastDay = new Date(Date.UTC(n("year"), n("month") - 1, n("day") - 1, 12));
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }).format(lastDay);
}
