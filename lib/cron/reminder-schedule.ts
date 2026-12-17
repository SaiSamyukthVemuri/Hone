export type ReminderKind = "24h" | "2h";

export const APPOINTMENT_REMINDER_CRON_SCHEDULE = "*/15 * * * *";
export const MATERIALIZE_RECURRING_BREAKS_CRON_SCHEDULE = "0 8 * * *";

export const CRON_INTERVAL_MINUTES = 15;

export const REMINDER_WINDOW_MINUTES: Record<
  ReminderKind,
  { start: number; end: number }
> = {
  "24h": { start: 23 * 60, end: 25 * 60 },
  "2h": { start: 105, end: 135 },
};

export function reminderWindowIso(
  kind: ReminderKind,
  nowMs: number,
): { startIso: string; endIso: string } {
  const w = REMINDER_WINDOW_MINUTES[kind];
  return {
    startIso: new Date(nowMs + w.start * 60_000).toISOString(),
    endIso: new Date(nowMs + w.end * 60_000).toISOString(),
  };
}

export function uncoveredOffsets(
  windowStartMin: number,
  windowEndMin: number,
  cronPeriodMin: number,
): number[] {
  const uncovered: number[] = [];
  const base = 100_000;
  for (let offset = 0; offset < 60; offset++) {
    const apptMinute = base + offset;
    let caught = false;
    for (let f = apptMinute - windowEndMin; f <= apptMinute - windowStartMin; f++) {
      if (f >= 0 && f % cronPeriodMin === 0) {
        caught = true;
        break;
      }
    }
    if (!caught) uncovered.push(offset);
  }
  return uncovered;
}

export function windowCoversAllOffsets(
  kind: ReminderKind,
  cronPeriodMin: number,
): boolean {
  const w = REMINDER_WINDOW_MINUTES[kind];
  return uncoveredOffsets(w.start, w.end, cronPeriodMin).length === 0;
}
