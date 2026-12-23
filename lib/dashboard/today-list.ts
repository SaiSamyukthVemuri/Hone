import { isCurrentAppointment } from "@/lib/dashboard/current-appointment";
import type { AppointmentStatus } from "@/lib/types/database";

export type TodayView = "compact" | "detailed";

// Constraint: "due" is over and waits for checkout or finishing, "after" is over and has something else left.
const PLACES = ["due", "ahead", "after", "done"] as const;
export type DayPlace = (typeof PLACES)[number];

const WARNINGS = ["allergy", "caution", "pinned note"] as const;
export type RowWarning = (typeof WARNINGS)[number];

export type TodayRow = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  isCurrent: boolean;
  isNext: boolean;
  started: boolean;
  place: DayPlace;
  warnings: readonly RowWarning[];
  unread: boolean;
};

const FOLDS = ["waiting", "finished"] as const;
export type FoldName = (typeof FOLDS)[number];
export type Folds = Readonly<Record<FoldName, ReadonlySet<string>>>;
export type FoldsShown = Readonly<Record<FoldName, boolean>>;
export type TodayLine = { visit: string } | { fold: FoldName; label: string; shown: boolean };
export type WaitingFor = "check out" | "finish";

const LISTED_WAITING = 2;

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

function longerWaiting(rows: readonly TodayRow[]): ReadonlySet<string> {
  const due = rows.filter((row) => row.place === "due")
    .sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt) || Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  return new Set(due.slice(0, -LISTED_WAITING).map((row) => row.id));
}

export function dayOrder<Row extends TodayRow>(rows: readonly Row[], isToday: boolean): readonly Row[] {
  if (!isToday) return rows;
  const longer = longerWaiting(rows);
  const byPlace = PLACES.flatMap((place) => rows.filter((row) => row.place === place));
  return [...byPlace.filter((row) => row.place === "due" && !longer.has(row.id)), ...byPlace.filter((row) => longer.has(row.id)), ...byPlace.filter((row) => row.place !== "due")];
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

export function foldsAtOpening(rows: readonly TodayRow[], isToday: boolean): Folds {
  const today = isToday ? rows : [];
  return { waiting: longerWaiting(today), finished: new Set(today.filter((row) => row.place === "done").map((row) => row.id)) };
}

export function sortFold(folds: Folds, name: FoldName, rows: readonly TodayRow[]): Folds {
  const kept = (fold: FoldName, place: DayPlace) => rows.filter((row) => folds[fold].has(row.id) && row.place === place).map((row) => row.id);
  return name === "finished"
    ? { ...folds, finished: new Set(kept("finished", "done")) }
    : { waiting: new Set(kept("waiting", "due")), finished: new Set([...folds.finished, ...kept("waiting", "done")]) };
}

// Constraint: a fold that is open keeps its visits, whatever is paid meanwhile. It is sorted again when it is closed.
export function foldsNow(folds: Folds, shown: FoldsShown, rows: readonly TodayRow[]): Folds {
  return FOLDS.reduce((at, name) => (shown[name] ? at : sortFold(at, name, rows)), folds);
}

export function todayLines(rows: readonly TodayRow[], folds: Folds, shown: FoldsShown, waitingFor: WaitingFor): TodayLine[] {
  const members = (name: FoldName) => rows.filter((row) => folds[name].has(row.id));
  const lineOf = (name: FoldName, label: (inside: readonly TodayRow[]) => string): TodayLine[] => {
    const inside = members(name);
    if (inside.length === 0) return [];
    return [{ fold: name, label: label(inside), shown: shown[name] }, ...(shown[name] ? inside.map((row) => ({ visit: row.id })) : [])];
  };
  const firstWaiting = members("waiting")[0];
  return [
    ...rows.flatMap((row): TodayLine[] => {
      if (row === firstWaiting) return lineOf("waiting", (inside) => waitingLabel(inside, waitingFor));
      return folds.waiting.has(row.id) || folds.finished.has(row.id) ? [] : [{ visit: row.id }];
    }),
    ...lineOf("finished", (inside) => finishedLabel(inside, inside.length === rows.length)),
  ];
}

export function anchorRow<Row extends TodayRow>(rows: readonly Row[], lines: readonly TodayLine[], isToday: boolean): Row | null {
  const listed = new Set(lines.flatMap((line) => ("visit" in line ? [line.visit] : [])));
  return (isToday && rows.find((row) => row.place !== "done" && listed.has(row.id))) || null;
}

function withWarnings(words: string, rows: readonly TodayRow[]): string {
  const warned = rows.filter((row) => row.warnings.length > 0);
  const kinds = WARNINGS.filter((kind) => warned.some((row) => row.warnings.includes(kind)));
  const named = [kinds.slice(0, -1).join(", "), kinds.at(-1)].filter(Boolean).join(" or ");
  const unread = rows.filter((row) => row.unread).length;
  return [
    words,
    warned.length > 0 && `${warned.length} with ${kinds[0] === "allergy" ? "an" : "a"} ${named}`,
    unread > 0 && `${unread} with records that could not be read`,
  ].filter(Boolean).join(", ");
}

export function waitingLabel(inside: readonly TodayRow[], waitingFor: WaitingFor): string {
  const due = inside.filter((row) => row.place === "due");
  return withWarnings(`${due.length || "No"} more to ${waitingFor}`, due);
}

export function finishedLabel(inside: readonly TodayRow[], isWholeDay: boolean): string {
  const done = inside.filter((row) => row.place === "done");
  const all = isWholeDay && done.length > 1 ? "All " : "";
  return withWarnings(`${all}${done.length || "No"} ${done.length === 1 ? "visit" : "visits"} finished`, done);
}
