export type LastVisitFilter = "any" | "3" | "6" | "12" | "none";

export const LAST_VISIT_FILTER_CHOICES: ReadonlyArray<Exclude<LastVisitFilter, "any">> = ["3", "6", "12", "none"];

export const LAST_VISIT_FILTER_LABEL: Record<Exclude<LastVisitFilter, "any">, string> = {
  "3": "Not seen in 3+ months",
  "6": "Not seen in 6+ months",
  "12": "Not seen in 12+ months",
  none: "No recorded visit",
};

export function parseLastVisitFilter(raw: string | string[] | undefined): LastVisitFilter {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "3" || v === "6" || v === "12" || v === "none" ? v : "any";
}

function localDateFormatter(timeZone: string): (iso: string) => string | null {
  const build = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = build(timeZone);
  } catch {
    fmt = build("UTC");
  }
  return (iso) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return null;
    const parts = fmt.formatToParts(at);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  };
}

export function studioLocalDate(iso: string, timeZone: string): string | null {
  return localDateFormatter(timeZone)(iso);
}

function cutoffFromToday(today: string, months: number): string {
  const [y, m, d] = today.split("-").map(Number);
  const total = y * 12 + (m - 1) - months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const daysInMonth = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, daysInMonth);
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

export function notSeenCutoffDate(nowIso: string, months: number, timeZone: string): string | null {
  const today = studioLocalDate(nowIso, timeZone);
  return today ? cutoffFromToday(today, months) : null;
}

export function lastVisitMatcher(months: number, nowIso: string, timeZone: string): (lastVisitIso: string) => boolean {
  const localDate = localDateFormatter(timeZone);
  const today = localDate(nowIso);
  const cutoff = today ? cutoffFromToday(today, months) : null;
  return (lastVisitIso) => {
    if (cutoff === null) return false;
    const visit = localDate(lastVisitIso);
    return visit !== null && visit <= cutoff;
  };
}

export function lastVisitIsAtLeastMonthsAgo(
  lastVisitIso: string,
  months: number,
  nowIso: string,
  timeZone: string,
): boolean {
  return lastVisitMatcher(months, nowIso, timeZone)(lastVisitIso);
}
