import { addDays } from "@/lib/booking/tz";

export const DASHBOARD_DAY_PARAM = "day";

export const DASHBOARD_DAY_MAX_OFFSET_DAYS = 365;

const CANONICAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseDashboardDay(
  raw: string | string[] | undefined,
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!CANONICAL_DAY.test(trimmed)) return null;
  const [y, m, d] = trimmed.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(probe.getTime())) return null;
  const canonical = probe.toISOString().slice(0, 10);
  return canonical === trimmed ? canonical : null;
}

export function resolveSelectedDay(
  raw: string | string[] | undefined,
  todayLocal: string,
): string {
  const parsed = parseDashboardDay(raw);
  if (parsed === null) return todayLocal;
  const { min, max } = dashboardDayBounds(todayLocal);
  if (parsed < min || parsed > max) return todayLocal;
  return parsed;
}

export function dashboardDayBounds(todayLocal: string): {
  min: string;
  max: string;
} {
  return {
    min: addDays(todayLocal, -DASHBOARD_DAY_MAX_OFFSET_DAYS),
    max: addDays(todayLocal, DASHBOARD_DAY_MAX_OFFSET_DAYS),
  };
}

export function canNavigatePrevious(
  selectedDay: string,
  todayLocal: string,
): boolean {
  return previousDay(selectedDay) >= dashboardDayBounds(todayLocal).min;
}

export function canNavigateNext(
  selectedDay: string,
  todayLocal: string,
): boolean {
  return nextDay(selectedDay) <= dashboardDayBounds(todayLocal).max;
}

export function isViewingToday(
  selectedDay: string,
  todayLocal: string,
): boolean {
  return selectedDay === todayLocal;
}

export function dashboardDayHref(args: {
  day: string;
  todayLocal: string;
  period?: string | null;
  who?: string | null;
}): string {
  const params = new URLSearchParams();
  if (args.period) params.set("period", args.period);
  if (args.day !== args.todayLocal) params.set(DASHBOARD_DAY_PARAM, args.day);
  if (args.who) params.set("who", args.who);
  const query = params.toString();
  return query ? `/dashboard?${query}` : "/dashboard";
}

export function calendarHrefForDashboardDay(args: {
  selectedDay: string;
  todayLocal: string;
}): string {
  if (args.selectedDay === args.todayLocal) return "/calendar";
  const params = new URLSearchParams({ [DASHBOARD_DAY_PARAM]: args.selectedDay });
  return `/calendar?${params.toString()}`;
}

export function previousDay(day: string): string {
  return addDays(day, -1);
}

export function nextDay(day: string): string {
  return addDays(day, 1);
}

export function formatSelectedDayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function shortDayLabel(day: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${day}T00:00:00Z`));
}

export function dayRelativeName(
  selectedDay: string,
  todayLocal: string,
): string | null {
  if (selectedDay === todayLocal) return "Today";
  if (selectedDay === nextDay(todayLocal)) return "Tomorrow";
  if (selectedDay === previousDay(todayLocal)) return "Yesterday";
  return null;
}

export function dayHeading(selectedDay: string, todayLocal: string): string {
  return (
    dayRelativeName(selectedDay, todayLocal) ??
    formatSelectedDayLabel(selectedDay)
  );
}

export function daySubLabel(
  selectedDay: string,
  todayLocal: string,
): string | null {
  return dayRelativeName(selectedDay, todayLocal) === null
    ? null
    : formatSelectedDayLabel(selectedDay);
}

export function emptyDayMessage(
  selectedDay: string,
  todayLocal: string,
): string {
  if (selectedDay === todayLocal) return "No appointments today.";
  if (selectedDay === nextDay(todayLocal)) return "No appointments tomorrow.";
  return `No appointments on ${formatSelectedDayLabel(selectedDay)}.`;
}
