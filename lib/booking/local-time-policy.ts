import { formatClockLabel, formatLocalDateLabel, formatTimeForStudio, resolveLocalTime, type TimeFormat } from "@/lib/booking/tz";

export type LocalTimeOption = { instant: string; label: string };

export type LocalStartChoice =
  | { ok: true; instant: Date }
  | { ok: false; reason: "skipped" | "ambiguous"; error: string; options: LocalTimeOption[] };

const zoneName = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";

export function appointmentStartFromLocal(
  localDate: string,
  localTime: string,
  tz: string,
  format: TimeFormat,
  chosen?: string | null,
): LocalStartChoice {
  const r = resolveLocalTime(localDate, localTime, tz);
  if (r.kind === "exact") return { ok: true, instant: r.instant };
  const day = formatLocalDateLabel(localDate);
  if (r.kind === "skipped") {
    const options = [r.earlier, r.later].map((d) => ({ instant: d.toISOString(), label: formatTimeForStudio(d, tz, format) }));
    return {
      ok: false,
      reason: "skipped",
      error: `${formatClockLabel(localTime, format)} doesn't exist on ${day}: the clocks go forward. Choose ${options[0].label} or ${options[1].label}.`,
      options,
    };
  }
  const chosenMs = chosen ? Date.parse(chosen) : NaN;
  if (chosenMs === r.earlier.getTime()) return { ok: true, instant: r.earlier };
  if (chosenMs === r.later.getTime()) return { ok: true, instant: r.later };
  const options = [r.earlier, r.later].map((d, i) => ({
    instant: d.toISOString(),
    label: `${formatTimeForStudio(d, tz, format)} ${zoneName(d, tz)} (${i === 0 ? "first" : "second"})`,
  }));
  return {
    ok: false,
    reason: "ambiguous",
    error: `${formatTimeForStudio(r.earlier, tz, format)} happens twice on ${day}: the clocks go back. Choose ${options[0].label} or ${options[1].label}.`,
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
  const start = resolveLocalTime(localDate, startLocal, tz);
  const end = resolveLocalTime(localDate, endLocal, tz);
  for (const [r, time] of [[start, startLocal], [end, endLocal]] as const) {
    if (r.kind !== "skipped") continue;
    const [a, b] = [r.earlier, r.later].map((d) => formatTimeForStudio(d, tz, format));
    return { ok: false, error: `${formatClockLabel(time, format)} doesn't exist on ${formatLocalDateLabel(localDate)}: the clocks go forward. Choose ${a} or ${b}.` };
  }
  const startsAt = start.kind === "exact" ? start.instant : start.kind === "ambiguous" ? start.earlier : start.later;
  const endsAt = end.kind === "exact" ? end.instant : end.kind === "ambiguous" ? end.later : end.earlier;
  return { ok: true, startsAt, endsAt };
}
