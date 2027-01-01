export type MemorySourcePoint = {
  at: string;
  isLatest: boolean;
};

export type MemorySources = {
  latestAt: string | null;
  notes: MemorySourcePoint | null;
  notesKind?: "notes" | "plan";
  setup: MemorySourcePoint | null;
};

export const NO_MEMORY_SOURCES: MemorySources = { latestAt: null, notes: null, setup: null };

export type MemorySourceLabels = { notes: string | null; setup: string | null };

function studioFormatter(locale: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, ...options });
  } catch {
    return new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options });
  }
}

function createDayLabel(nowIso: string, timeZone: string) {
  let year: Intl.DateTimeFormat | undefined;
  let currentYear: string | undefined;
  let day: Intl.DateTimeFormat | undefined;
  let dayWithYear: Intl.DateTimeFormat | undefined;
  return (iso: string) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return null;
    year ??= studioFormatter("en-GB", timeZone, { year: "numeric" });
    currentYear ??= year.format(new Date(nowIso));
    if (year.format(at) === currentYear) {
      day ??= studioFormatter("en-GB", timeZone, { day: "numeric", month: "short" });
      return day.format(at);
    }
    dayWithYear ??= studioFormatter("en-GB", timeZone, { day: "numeric", month: "short", year: "numeric" });
    return dayWithYear.format(at);
  };
}

function createDayKey(timeZone: string) {
  let key: Intl.DateTimeFormat | undefined;
  return (iso: string) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return null;
    key ??= studioFormatter("en-CA", timeZone, { year: "numeric", month: "2-digit", day: "2-digit" });
    return key.format(at);
  };
}

export function studioDayLabel(iso: string, nowIso: string, timeZone: string): string | null {
  return createDayLabel(nowIso, timeZone)(iso);
}

export function studioDayKey(iso: string, timeZone: string): string | null {
  return createDayKey(timeZone)(iso);
}

export function createMemorySourceLabels(nowIso: string, timeZone: string) {
  const dayLabel = createDayLabel(nowIso, timeZone);
  const dayKey = createDayKey(timeZone);
  return (sources: MemorySources | null | undefined) => formatMemorySources(sources, dayLabel, dayKey);
}

export function memorySourceLabels(
  sources: MemorySources | null | undefined,
  nowIso: string,
  timeZone: string,
): MemorySourceLabels {
  return createMemorySourceLabels(nowIso, timeZone)(sources);
}

function formatMemorySources(
  sources: MemorySources | null | undefined,
  dayLabel: (iso: string) => string | null,
  dayKey: (iso: string) => string | null,
): MemorySourceLabels {
  if (!sources) return { notes: null, setup: null };
  const latest = sources.latestAt ? dayLabel(sources.latestAt) : null;
  const label = (what: string, point: MemorySourcePoint | null, missing: string): string | null => {
    if (!point) return null;
    const day = dayLabel(point.at);
    if (!day) return null;
    if (point.isLatest) return `${what} from ${day}`;
    if (!latest) return `${what} from ${day} (an earlier visit)`;
    const latestKey = sources.latestAt ? dayKey(sources.latestAt) : null;
    if (latestKey !== null && latestKey === dayKey(point.at)) return `${what} from ${day}`;
    return `${what} from ${day} (the latest visit on ${latest} ${missing})`;
  };
  return {
    notes:
      sources.notesKind === "plan"
        ? label("Plan", sources.notes, "has no plan for next time")
        : label("Notes", sources.notes, "has no notes"),
    setup: label("Setup", sources.setup, "has no charted setup"),
  };
}
