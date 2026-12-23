import { isCurrentAppointment } from "@/lib/dashboard/current-appointment";
import type { AppointmentStatus } from "@/lib/types/database";

export type TodayView = "compact" | "detailed";

export type TodayRow = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  isCurrent: boolean;
  isNext: boolean;
  started: boolean;
};

export type OpenRows = Readonly<Record<string, boolean>>;

const FINISHED: ReadonlySet<AppointmentStatus> = new Set(["completed", "no_show", "cancelled"]);

export function isFinished(row: Pick<TodayRow, "status">): boolean {
  return FINISHED.has(row.status);
}

function hasStarted(row: Pick<TodayRow, "startsAt" | "status">, nowMs: number): boolean {
  return isFinished(row) || Date.parse(row.startsAt) <= nowMs;
}

export function openByDefault(row: Pick<TodayRow, "status">, view: TodayView): boolean {
  return view === "detailed" && !isFinished(row);
}

export function openingRows(rows: readonly TodayRow[], view: TodayView): Record<string, boolean> {
  return Object.fromEntries(rows.map((row) => [row.id, openByDefault(row, view)]));
}

export function isRowOpen(row: TodayRow, view: TodayView, open: OpenRows): boolean {
  return open[row.id] ?? openByDefault(row, view);
}

export function rowsAt<Row extends TodayRow>(rows: readonly Row[], nowMs: number, isToday: boolean): readonly Row[] {
  const coming = isToday ? rows.filter((row) => !isFinished(row) && Date.parse(row.startsAt) > nowMs) : [];
  const next = Math.min(...coming.map((row) => Date.parse(row.startsAt)));
  let changed = false;
  const at = rows.map((row) => {
    const isCurrent = isCurrentAppointment({ id: row.id, starts_at: row.startsAt, ends_at: row.endsAt, status: row.status }, nowMs);
    const isNext = coming.includes(row) && Date.parse(row.startsAt) === next;
    const started = hasStarted(row, nowMs);
    if (isCurrent === row.isCurrent && isNext === row.isNext && started === row.started) return row;
    changed = true;
    return { ...row, isCurrent, isNext, started };
  });
  return changed ? at : rows;
}

export type AroundNow = {
  now: string;
  tops: readonly string[];
  through: string;
};

export function aroundNow(rows: readonly TodayRow[], isToday: boolean): AroundNow | null {
  if (!isToday || rows.length === 0) return null;
  const last = rows.length - 1;
  const firstCurrent = rows.findIndex((row) => row.isCurrent);
  const lastCurrent = rows.map((row) => row.isCurrent).lastIndexOf(true);
  const next = rows.findIndex((row) => row.isNext);
  const now = lastCurrent >= 0 ? lastCurrent : next >= 0 ? next : last;
  const earliest = Math.max(0, Math.min(now - 2, firstCurrent >= 0 ? firstCurrent - 1 : now));
  return {
    now: rows[now]!.id,
    tops: rows.slice(earliest, Math.max(now, 1)).map((row) => row.id),
    through: rows[next > now ? next : Math.min(now + 1, last)]!.id,
  };
}
