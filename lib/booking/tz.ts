function partsInTz(date: Date, tz: string): Record<string, string> {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const out: Record<string, string> = {};
  for (const part of f.formatToParts(date)) {
    out[part.type] = part.value;
  }
  return out;
}

export function tzOffsetMinutes(date: Date, tz: string): number {
  const parts = partsInTz(date, tz);
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second),
  );
  return (asIfUtc - date.getTime()) / 60000;
}

export function utcInstantFromLocal(
  localDate: string,
  localTime: string,
  tz: string,
): Date {
  const naive = new Date(`${localDate}T${localTime}:00.000Z`);
  const firstOffsetMin = tzOffsetMinutes(naive, tz);
  let corrected = naive.getTime() - firstOffsetMin * 60_000;
  const secondOffsetMin = tzOffsetMinutes(new Date(corrected), tz);
  if (secondOffsetMin !== firstOffsetMin) {
    corrected = naive.getTime() - secondOffsetMin * 60_000;
  }
  return new Date(corrected);
}

export type LocalTimeResolution =
  | { kind: "exact"; instant: Date }
  | { kind: "ambiguous"; earlier: Date; later: Date }
  | { kind: "skipped"; earlier: Date; later: Date };

// Constraint: daylight saving policy (Dec 2026): a skipped time has no instant, a repeated one needs a choice.
export function resolveLocalTime(localDate: string, localTime: string, tz: string): LocalTimeResolution {
  const naive = Date.parse(`${localDate}T${localTime}:00.000Z`);
  const before = tzOffsetMinutes(new Date(naive - 86_400_000), tz);
  const after = tzOffsetMinutes(new Date(naive + 86_400_000), tz);
  const hits = [...new Set([before, after, tzOffsetMinutes(new Date(naive), tz)])]
    .map((o) => naive - o * 60_000)
    .filter((ms) => localDateString(new Date(ms), tz) === localDate && localTimeString(new Date(ms), tz) === localTime)
    .sort((a, b) => a - b);
  if (hits.length === 1) return { kind: "exact", instant: new Date(hits[0]) };
  if (hits.length > 1) return { kind: "ambiguous", earlier: new Date(hits[0]), later: new Date(hits[hits.length - 1]) };
  return { kind: "skipped", earlier: new Date(naive - after * 60_000), later: new Date(naive - before * 60_000) };
}

export function localDateString(d: Date, tz: string): string {
  return dateFormatterFor(tz).format(d);
}

const MAX_FORMATTERS_PER_KIND = 64;
const DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function dateFormatterFor(tz: string): Intl.DateTimeFormat {
  let f = DATE_FORMATTERS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    if (DATE_FORMATTERS.size < MAX_FORMATTERS_PER_KIND) DATE_FORMATTERS.set(tz, f);
  }
  return f;
}

function normalizeHour24(time: string): string {
  return time.startsWith("24:") ? `00:${time.slice(3)}` : time;
}

export function localTimeString(d: Date, tz: string): string {
  const f = timeFormatterFor(tz);
  return normalizeHour24(f.format(d));
}

const TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function timeFormatterFor(tz: string): Intl.DateTimeFormat {
  let f = TIME_FORMATTERS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    if (TIME_FORMATTERS.size < MAX_FORMATTERS_PER_KIND) TIME_FORMATTERS.set(tz, f);
  }
  return f;
}

export function localTimeString12h(d: Date, tz: string): string {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return f.format(d);
}

export type TimeFormat = "12h" | "24h";

export function resolveTimeFormat(
  studio: { time_format_preference?: string | null } | null | undefined,
): TimeFormat {
  return studio?.time_format_preference === "24h" ? "24h" : "12h";
}

export function formatTimeForStudio(
  d: Date,
  tz: string,
  format: TimeFormat,
): string {
  return format === "24h" ? localTimeString(d, tz) : localTimeString12h(d, tz);
}

export function isAllDayInterval(
  startsAtIso: string,
  endsAtIso: string,
  tz: string,
): boolean {
  const start = new Date(startsAtIso);
  const end = new Date(endsAtIso);
  if (localTimeString(start, tz) !== "00:00") return false;
  if (localTimeString(end, tz) !== "00:00") return false;
  return addDays(localDateString(start, tz), 1) === localDateString(end, tz);
}

export function formatClockLabel(hhmm: string, format: TimeFormat): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]);
  const min = m[2];
  if (!Number.isFinite(h) || h < 0 || h > 23) return hhmm;
  if (format === "24h") return `${String(h).padStart(2, "0")}:${min}`;
  const period = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${min} ${period}`;
}

export function formatLocalDateLabel(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function localLongDate(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

export function localWeekdayDate(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(d);
}

export function localDayOfWeek(d: Date, tz: string): number {
  const dateStr = localDateString(d, tz);
  const asUtc = new Date(`${dateStr}T12:00:00Z`);
  return asUtc.getUTCDay();
}

export function localMinutesSinceMidnight(time: string): number {
  const [h, m] = time.split(":");
  return Number(h) * 60 + Number(m);
}

export function minutesToHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function startOfWeek(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export function todayInTz(tz: string): string {
  return localDateString(new Date(), tz);
}
