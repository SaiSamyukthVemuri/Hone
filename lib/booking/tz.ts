import { servedOffsetMinutes } from "./studio-clock";

export type ZonedFormat = Omit<Intl.DateTimeFormatOptions, "timeZone" | "timeZoneName" | "timeStyle"> & { timeStyle?: "short" | "medium" };

// Constraint: a browser's zone rules can be out of date, so the offset the server sent wins here.
function onStudioClock(d: Date, tz: string): { at: Date; zone: string } {
  const minutes = servedOffsetMinutes(d, tz);
  return minutes === null ? { at: d, zone: tz } : { at: new Date(d.getTime() + minutes * 60_000), zone: "UTC" };
}

const DISPLAY_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
let displayConstructor: typeof Intl.DateTimeFormat;

function isPrimitiveOption(value: unknown): boolean {
  return typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
}

export function displayFormatter(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions & { timeZone: string },
): Intl.DateTimeFormat {
  if ((typeof window === "undefined" && locale === undefined) || !Object.values(options).every(isPrimitiveOption)) {
    return new Intl.DateTimeFormat(locale, options);
  }
  if (displayConstructor !== Intl.DateTimeFormat) {
    DISPLAY_FORMATTERS.clear();
    displayConstructor = Intl.DateTimeFormat;
  }
  const key = JSON.stringify({ locale, options });
  const cached = DISPLAY_FORMATTERS.get(key);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat(locale, options);
  if (typeof window !== "undefined" && DISPLAY_FORMATTERS.size === 0) queueMicrotask(() => DISPLAY_FORMATTERS.clear());
  if (DISPLAY_FORMATTERS.size >= MAX_FORMATTERS_PER_KIND) {
    DISPLAY_FORMATTERS.delete(DISPLAY_FORMATTERS.keys().next().value!);
  }
  DISPLAY_FORMATTERS.set(key, formatter);
  return formatter;
}

export function formatInZone(d: Date, tz: string, locale: string | undefined, options: ZonedFormat): string {
  const { at, zone } = onStudioClock(d, tz);
  return displayFormatter(locale, { ...options, timeZone: zone }).format(at);
}

// Constraint: a browser with old rules knows the wrong short name too, so it says the offset instead.
export function zoneLabel(d: Date, tz: string): string {
  const clock: ZonedFormat = { dateStyle: "short", timeStyle: "short" };
  const own = displayFormatter("en-CA", { ...clock, timeZone: tz }).format(d);
  if (own === formatInZone(d, tz, "en-CA", clock)) {
    const parts = displayFormatter(undefined, { timeZone: tz, hour: "numeric", timeZoneName: "short" }).formatToParts(d);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  }
  const minutes = tzOffsetMinutes(d, tz);
  const size = Math.abs(minutes);
  return `GMT${minutes < 0 ? "-" : "+"}${Math.floor(size / 60)}${size % 60 ? `:${size % 60}` : ""}`;
}

const PARTS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function partsFormatterFor(tz: string): Intl.DateTimeFormat {
  let f = PARTS_FORMATTERS.get(tz);
  if (f) partsSlot.hit(tz);
  else {
    f = new Intl.DateTimeFormat("en-CA", {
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
    if (PARTS_FORMATTERS.size < MAX_FORMATTERS_PER_KIND - 1) PARTS_FORMATTERS.set(tz, f);
    else partsSlot.store(PARTS_FORMATTERS, tz, f);
  }
  return f;
}

const EXTRA_MISS_LIMIT = 8;

function lastSlot() {
  let originalZone: string;
  let extraMisses = 0;
  let consecutiveMisses = 0;
  let zone: string;
  let pending: string | undefined;
  return {
    hit(tz: string) {
      if (tz === zone && tz !== originalZone && extraMisses > 0) extraMisses--;
      pending = undefined;
    },
    store(cache: Map<string, Intl.DateTimeFormat>, tz: string, formatter: Intl.DateTimeFormat) {
      if (cache.size === MAX_FORMATTERS_PER_KIND) {
        consecutiveMisses = pending === tz ? consecutiveMisses + 1 : 1;
        pending = tz;
        if (tz === originalZone) extraMisses++;
        if (extraMisses < EXTRA_MISS_LIMIT) {
          if (consecutiveMisses < 2) return;
        } else if (tz !== originalZone) {
          if (consecutiveMisses < EXTRA_MISS_LIMIT) return;
          extraMisses = 0;
        }
        cache.delete(zone);
      } else {
        originalZone = tz;
      }
      cache.set(tz, formatter);
      zone = tz;
      pending = undefined;
    },
  };
}

const partsSlot = lastSlot();
const dateSlot = lastSlot();
const timeSlot = lastSlot();

function partsInTz(date: Date, tz: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of partsFormatterFor(tz).formatToParts(date)) {
    out[part.type] = part.value;
  }
  return out;
}

export function tzOffsetMinutes(date: Date, tz: string): number {
  const served = servedOffsetMinutes(date, tz);
  if (served !== null) return served;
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
  const { at, zone } = onStudioClock(d, tz);
  return dateFormatterFor(zone).format(at);
}

const MAX_FORMATTERS_PER_KIND = 64;
const DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function dateFormatterFor(tz: string): Intl.DateTimeFormat {
  let f = DATE_FORMATTERS.get(tz);
  if (f) dateSlot.hit(tz);
  else {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    if (DATE_FORMATTERS.size < MAX_FORMATTERS_PER_KIND - 1) DATE_FORMATTERS.set(tz, f);
    else dateSlot.store(DATE_FORMATTERS, tz, f);
  }
  return f;
}

function normalizeHour24(time: string): string {
  return time.startsWith("24:") ? `00:${time.slice(3)}` : time;
}

export function localTimeString(d: Date, tz: string): string {
  const { at, zone } = onStudioClock(d, tz);
  return normalizeHour24(timeFormatterFor(zone).format(at));
}

const TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function timeFormatterFor(tz: string): Intl.DateTimeFormat {
  let f = TIME_FORMATTERS.get(tz);
  if (f) timeSlot.hit(tz);
  else {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    if (TIME_FORMATTERS.size < MAX_FORMATTERS_PER_KIND - 1) TIME_FORMATTERS.set(tz, f);
    else timeSlot.store(TIME_FORMATTERS, tz, f);
  }
  return f;
}

const TIME_12H_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
export function localTimeString12h(d: Date, tz: string): string {
  const { at, zone } = onStudioClock(d, tz);
  let formatter = TIME_12H_FORMATTERS.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true });
    if (TIME_12H_FORMATTERS.size < MAX_FORMATTERS_PER_KIND) TIME_12H_FORMATTERS.set(zone, formatter);
  }
  return formatter.format(at);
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
  return displayFormatter("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function localLongDate(d: Date, tz: string): string {
  return formatInZone(d, tz, "en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export function localWeekdayDate(d: Date, tz: string): string {
  return formatInZone(d, tz, "en-US", { weekday: "long", month: "long", day: "numeric" });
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

export function minutesNowInTz(tz: string): number {
  return localMinutesSinceMidnight(localTimeString(new Date(), tz));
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
