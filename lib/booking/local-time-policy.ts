import { isRealLocalDate } from "@/lib/business-analytics/period";
import { formatClockLabel, formatLocalDateLabel, localDateString, localTimeString, resolveLocalTime, zoneLabel, type TimeFormat } from "@/lib/booking/tz";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type LocalTimeOption = { label: string; localTime: string; occurrence: "first" | "second" | null };

export type LocalTimeProblem = { ok: false; reason: "skipped" | "ambiguous"; error: string; options: LocalTimeOption[] };

const isTypedTime = (localDate: string, localTime: string) => isRealLocalDate(localDate) && TIME_RE.test(localTime);

function skippedProblem(localDate: string, localTime: string, around: Date[], tz: string, format: TimeFormat): LocalTimeProblem {
  const options = around
    .filter((d) => localDateString(d, tz) === localDate)
    .map((d) => localTimeString(d, tz))
    .map((time) => ({ label: formatClockLabel(time, format), localTime: time, occurrence: null }));
  return {
    ok: false,
    reason: "skipped",
    error: `${formatClockLabel(localTime, format)} doesn't exist on ${formatLocalDateLabel(localDate)}: the clocks go forward. Choose ${options.map((o) => o.label).join(" or ") || "another day"}.`,
    options,
  };
}

export function appointmentStartFromLocal(
  localDate: string,
  localTime: string,
  tz: string,
  format: TimeFormat,
  occurrence?: string | null,
): { ok: true; instant: Date } | LocalTimeProblem | null {
  if (!isTypedTime(localDate, localTime)) return null;
  const r = resolveLocalTime(localDate, localTime, tz);
  if (r.kind === "exact") return { ok: true, instant: r.instant };
  if (r.kind === "skipped") return skippedProblem(localDate, localTime, [r.earlier, r.later], tz, format);
  if (occurrence === "first") return { ok: true, instant: r.earlier };
  if (occurrence === "second") return { ok: true, instant: r.later };
  const clock = formatClockLabel(localTime, format);
  const options = ([["first", r.earlier], ["second", r.later]] as const).map(([which, d]) => ({
    label: `${clock} ${zoneLabel(d, tz)} (${which})`,
    localTime,
    occurrence: which,
  }));
  return {
    ok: false,
    reason: "ambiguous",
    error: `${clock} happens twice on ${formatLocalDateLabel(localDate)}: the clocks go back. Choose ${options[0].label} or ${options[1].label}.`,
    options,
  };
}

// Constraint: a block covers a repeated hour in full (start at the first occurrence, end at the second).
export function blockRangeFromLocal(
  localDate: string,
  startLocal: string,
  endLocal: string,
  tz: string,
  format: TimeFormat,
): { ok: true; startsAt: Date; endsAt: Date } | { ok: false; error: string } {
  if (!isTypedTime(localDate, startLocal) || !isTypedTime(localDate, endLocal)) {
    return { ok: false, error: "Enter a valid date and times." };
  }
  const start = resolveLocalTime(localDate, startLocal, tz);
  const end = resolveLocalTime(localDate, endLocal, tz);
  if (start.kind === "skipped") return skippedProblem(localDate, startLocal, [start.earlier, start.later], tz, format);
  if (end.kind === "skipped") return skippedProblem(localDate, endLocal, [end.earlier, end.later], tz, format);
  return {
    ok: true,
    startsAt: start.kind === "exact" ? start.instant : start.earlier,
    endsAt: end.kind === "exact" ? end.instant : end.later,
  };
}
