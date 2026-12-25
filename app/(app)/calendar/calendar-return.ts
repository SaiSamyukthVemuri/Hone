import { readAheadWeek } from "@/lib/booking/reporting-period";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type ParamValue = string | string[] | null | undefined;

export type CalendarReturnContext = {
  view?: ParamValue;
  day?: ParamValue;
  week?: ParamValue;
  month?: ParamValue;
};

function firstValue(v: ParamValue): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

export function buildCalendarReturnParams(ctx: CalendarReturnContext): string {
  const params = new URLSearchParams();

  const rawView = firstValue(ctx.view);
  const view = rawView === "month" ? "month" : rawView === "week" ? "week" : rawView === "day" ? "day" : null;
  if (view) params.set("view", view);

  const day = firstValue(ctx.day);
  if (day && DATE_RE.test(day)) params.set("day", day);

  const week = firstValue(ctx.week);
  if (week && DATE_RE.test(week)) params.set("week", week);

  const month = firstValue(ctx.month);
  if (month && DATE_RE.test(month)) params.set("month", month);

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function appointmentReturn(ctx: CalendarReturnContext & { from?: ParamValue; ahead?: ParamValue }): { href: string; label: string } {
  const from = firstValue(ctx.from);
  if (from !== "overview") return { href: calendarReturnHref(ctx), label: "Calendar" };
  const day = firstValue(ctx.day);
  return { href: `/financials/overview?ahead=${readAheadWeek(firstValue(ctx.ahead) ?? undefined)}${day && DATE_RE.test(day) ? `&day=${day}` : ""}`, label: "Overview" };
}

export function calendarReturnHref(ctx: CalendarReturnContext): string {
  return `/calendar${buildCalendarReturnParams(ctx)}`;
}
