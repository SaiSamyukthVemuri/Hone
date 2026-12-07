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

export function studioDayLabel(iso: string, nowIso: string, timeZone: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const fmt = (tz: string, opts: Intl.DateTimeFormatOptions, d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...opts }).format(d);
  const run = (tz: string) => {
    const year = fmt(tz, { year: "numeric" }, at);
    const nowYear = fmt(tz, { year: "numeric" }, new Date(nowIso));
    return fmt(tz, year === nowYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }, at);
  };
  try {
    return run(timeZone);
  } catch {
    return run("UTC");
  }
}

export function studioDayKey(iso: string, timeZone: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const run = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try {
    return run(timeZone);
  } catch {
    return run("UTC");
  }
}

export function memorySourceLabels(
  sources: MemorySources | null | undefined,
  nowIso: string,
  timeZone: string,
): MemorySourceLabels {
  if (!sources) return { notes: null, setup: null };
  const latest = sources.latestAt ? studioDayLabel(sources.latestAt, nowIso, timeZone) : null;
  const label = (what: string, point: MemorySourcePoint | null, missing: string): string | null => {
    if (!point) return null;
    const day = studioDayLabel(point.at, nowIso, timeZone);
    if (!day) return null;
    if (point.isLatest) return `${what} from ${day}`;
    if (!latest) return `${what} from ${day} (an earlier visit)`;
    const latestKey = sources.latestAt ? studioDayKey(sources.latestAt, timeZone) : null;
    if (latestKey !== null && latestKey === studioDayKey(point.at, timeZone)) return `${what} from ${day}`;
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
