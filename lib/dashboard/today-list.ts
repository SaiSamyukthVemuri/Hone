import { isCurrentAppointment } from "@/lib/dashboard/current-appointment";
import type { AppointmentStatus } from "@/lib/types/database";

export type TodayView = "compact" | "detailed";

// Constraint: "due" is over and waits for checkout or finishing, "after" is over and has something else left.
const PLACES = ["due", "ahead", "after", "done"] as const;
export type DayPlace = (typeof PLACES)[number];

export type TodayRow = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  isCurrent: boolean;
  isNext: boolean;
  started: boolean;
  place: DayPlace;
  hasWarning: boolean;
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

export function dayOrder<Row extends TodayRow>(rows: readonly Row[], isToday: boolean): readonly Row[] {
  return isToday ? PLACES.flatMap((place) => rows.filter((row) => row.place === place)) : rows;
}

export function keepOrder(ids: readonly string[], opened: readonly string[]): string[] {
  const kept = opened.filter((id) => ids.includes(id));
  ids.forEach((id, at) => {
    if (!kept.includes(id)) kept.splice(at === 0 ? 0 : kept.indexOf(ids[at - 1]!) + 1, 0, id);
  });
  return kept;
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

export function anchorRow<Row extends TodayRow>(rows: readonly Row[], isToday: boolean): Row | null {
  return (isToday && rows.find((row) => row.place !== "done")) || null;
}

export function finishedRows(rows: readonly TodayRow[], isToday: boolean): ReadonlySet<string> {
  return new Set(isToday ? rows.filter((row) => row.place === "done").map((row) => row.id) : []);
}

export function finishedLabel(rows: readonly TodayRow[], folded: ReadonlySet<string>): string {
  const warnings = rows.filter((row) => folded.has(row.id) && row.hasWarning).length;
  const all = folded.size > 1 && folded.size === rows.length ? "All " : "";
  const visits = `${all}${folded.size} ${folded.size === 1 ? "visit" : "visits"} finished`;
  return warnings > 0 ? `${visits}, ${warnings} with an allergy or caution` : visits;
}
