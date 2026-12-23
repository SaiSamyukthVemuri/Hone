import { describe, expect, it } from "vitest";
import {
  anchorRow, dayOrder, foldsAtOpening, foldsNow, isRowOpen, keepOrder, openByDefault, openingRows, rowsAt, sortFold, todayLines,
  type FoldsShown, type TodayLine, type TodayRow, type WaitingFor,
} from "@/lib/dashboard/today-list";

const at = (hhmm: string) => `2026-11-02T${hhmm}:00.000Z`;
const NOW = Date.parse(at("12:00"));
const row = (id: string, start: string, end: string, over: Partial<TodayRow> = {}): TodayRow => ({
  id, startsAt: at(start), endsAt: at(end), status: "confirmed", isCurrent: false, isNext: false, started: Date.parse(at(start)) <= NOW, place: "ahead", warnings: [], unread: false, ...over,
});
const CLOSED: FoldsShown = { waiting: false, finished: false };
const linesOf = (rows: readonly TodayRow[], shown = CLOSED, isToday = true, folds = foldsAtOpening(rows, isToday), waitingFor: WaitingFor = "check out") => todayLines(rows, foldsNow(folds, shown, rows), shown, waitingFor);
const said = (lines: readonly TodayLine[]) => lines.map((line) => ("visit" in line ? line.visit : line.label));

describe("which rows are open", () => {
  it("Compact opens none, also not the current one, so the next client stays on the screen; Detailed opens what is not finished", () => {
    expect(openByDefault({ status: "confirmed" }, "compact")).toBe(false);
    expect(openByDefault({ status: "confirmed" }, "detailed")).toBe(true);
    for (const status of ["completed", "no_show", "cancelled"] as const) expect(openByDefault({ status }, "detailed"), status).toBe(false);
  });
  it("the person's own choice wins over the default", () => {
    const current = row("a", "11:30", "12:30", { isCurrent: true });
    expect(isRowOpen(current, "detailed", { a: false })).toBe(false);
    expect(isRowOpen(row("b", "09:00", "10:00", { status: "completed" }), "compact", { b: true })).toBe(true);
    expect(isRowOpen(current, "compact", {})).toBe(false);
  });
  it("what was open when the list opened stays open after the visit is completed", () => {
    const rows = [row("a", "11:30", "12:30", { isCurrent: true })];
    const open = openingRows(rows, "detailed");
    expect(open).toEqual({ a: true });
    expect(isRowOpen({ ...rows[0]!, status: "completed", isCurrent: false }, "detailed", open)).toBe(true);
  });
});

describe("current visits at a moment", () => {
  it("marks every overlapping visit and never a finished one", () => {
    const rows = [
      row("a", "11:30", "12:30"), row("b", "11:45", "12:15"), row("c", "12:00", "13:00"),
      row("d", "11:30", "12:30", { status: "completed" }), row("e", "12:15", "13:00"),
    ];
    expect(rowsAt(rows, NOW, true).filter((r) => r.isCurrent).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
  it("hands back the same rows when nothing changed, so a clock tick redraws nothing", () => {
    const rows = [row("a", "11:30", "12:30", { isCurrent: true }), row("b", "13:00", "14:00", { isNext: true })];
    expect(rowsAt(rows, NOW, true)).toBe(rows);
    expect(rowsAt(rows, Date.parse(at("13:10")), true).map((r) => r.isCurrent)).toEqual([false, true]);
  });
  it("a visit has started from its first minute on, and a finished one counts as started", () => {
    const rows = [row("a", "12:30", "13:00"), row("b", "15:00", "16:00", { status: "completed", started: true })];
    expect(rowsAt(rows, NOW, true).map((r) => r.started)).toEqual([false, true]);
    expect(rowsAt(rows, Date.parse(at("12:30")), true).map((r) => r.started)).toEqual([true, true]);
    expect(rowsAt(rows, Date.parse(at("14:00")), true)[0]).toMatchObject({ started: true, isCurrent: false });
  });
});

describe("who is coming next", () => {
  const rows = [row("late", "11:30", "12:30"), row("gone", "12:15", "13:00", { status: "no_show" }), row("b", "12:30", "13:00"), row("c", "12:30", "13:30"), row("d", "14:00", "15:00")];
  const next = (nowMs: number, isToday = true) => rowsAt(rows, nowMs, isToday).filter((r) => r.isNext).map((r) => r.id);
  it("the first visit still to start, and both when two practitioners start together", () => {
    expect(next(NOW)).toEqual(["b", "c"]);
    expect(next(Date.parse(at("12:30")))).toEqual(["d"]);
    expect(next(Date.parse(at("14:00")))).toEqual([]);
  });
  it("nobody on a day that is not today", () => {
    expect(next(NOW, false)).toEqual([]);
  });
});

describe("the order of the day", () => {
  const day = [
    row("done", "08:00", "09:00", { status: "completed", place: "done", warnings: ["allergy"] }),
    row("uncharted", "09:00", "10:00", { status: "completed", place: "after" }),
    row("unpaid", "10:00", "11:00", { status: "completed", place: "due" }),
    row("gone", "10:30", "11:00", { status: "no_show", place: "done" }),
    row("over", "11:00", "11:45", { place: "due" }),
    row("now", "11:30", "12:30", { isCurrent: true }),
    row("next", "13:00", "14:00"),
  ];
  const order = (rows: readonly TodayRow[]) => rows.map((r) => r.id);
  it("who must be checked out, who is here and who is coming, what is left to do, then the finished visits", () => {
    expect(order(dayOrder(day, true))).toEqual(["unpaid", "over", "now", "next", "uncharted", "done", "gone"]);
  });
  it("any other day keeps the order of the clock", () => {
    expect(dayOrder(day, false)).toBe(day);
  });
  it("now is the first visit that is not finished", () => {
    const now = (rows: readonly TodayRow[], isToday = true) => anchorRow(rows, linesOf(rows), isToday)?.id ?? null;
    expect(now(dayOrder(day, true))).toBe("unpaid");
    expect(now([day[0]!, day[6]!])).toBe("next");
    expect(now([day[0]!, day[3]!])).toBeNull();
    expect(now([])).toBeNull();
    expect(now(day, false)).toBeNull();
  });
  it("once shown, the order stays: a new visit takes its place, a removed one leaves", () => {
    expect(keepOrder(["b", "c", "a"], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(keepOrder(["x", "b", "y", "a"], ["a", "b", "c"])).toEqual(["x", "a", "b", "y"]);
    expect(keepOrder([], ["a"])).toEqual([]);
  });
});

describe("the finished visits", () => {
  const done = (id: string, over: Partial<TodayRow> = {}) => row(id, "08:00", "09:00", { status: "completed", place: "done", ...over });
  const day = [done("a", { warnings: ["allergy"] }), done("b"), row("c", "13:00", "14:00", { warnings: ["allergy"] })];
  it("fold together, also a single one, and only today", () => {
    expect(said(linesOf(day))).toEqual(["c", "2 visits finished, 1 with an allergy"]);
    expect(said(linesOf([day[1]!, day[2]!]))).toEqual(["c", "1 visit finished"]);
    expect(said(linesOf(day, CLOSED, false))).toEqual(["a", "b", "c"]);
  });
  it("say how many carry which warning, pinned notes too, so none disappears without a word", () => {
    const says = (...rows: readonly TodayRow[]) => said(linesOf(rows));
    expect(says(done("a", { warnings: ["pinned note"] }))).toEqual(["1 visit finished, 1 with a pinned note"]);
    expect(says(done("a", { warnings: ["caution"] }), done("b", { warnings: ["pinned note"] }))).toEqual(["All 2 visits finished, 2 with a caution or pinned note"]);
    expect(says(done("a", { warnings: ["pinned note", "caution"] }), done("b", { warnings: ["allergy"] }), done("c"))).toEqual(["All 3 visits finished, 2 with an allergy, caution or pinned note"]);
  });
});

describe("many visits that wait for checkout", () => {
  const due = (hour: number, over: Partial<TodayRow> = {}) => row(`due${hour}`, `0${hour}:00`, `0${hour}:45`, { status: "completed", place: "due", ...over });
  const rest = [row("now", "11:30", "12:30", { isCurrent: true }), row("next", "13:00", "14:00", { isNext: true })];
  const morning = (count: number) => dayOrder([...Array.from({ length: count }, (_, i) => due(i + 1)), ...rest], true);
  it("the two that finished last stay as rows, the older ones are one line under them, then who is here and who is next", () => {
    expect(said(linesOf(morning(0)))).toEqual(["now", "next"]);
    expect(said(linesOf(morning(1)))).toEqual(["due1", "now", "next"]);
    expect(said(linesOf(morning(2)))).toEqual(["due1", "due2", "now", "next"]);
    expect(said(linesOf(morning(3)))).toEqual(["due2", "due3", "1 more to check out", "now", "next"]);
    expect(said(linesOf(morning(8)))).toEqual(["due7", "due8", "6 more to check out", "now", "next"]);
    expect(said(linesOf(morning(4), { waiting: true, finished: false }))).toEqual(["due3", "due4", "2 more to check out", "due1", "due2", "now", "next"]);
    expect(said(linesOf(morning(3), CLOSED, true, undefined, "finish"))[2]).toBe("1 more to finish");
  });
  it("finished last is the end of the visit, not its start, and visits that end together are always sorted the same way", () => {
    const long = row("long", "01:00", "11:50", { status: "completed", place: "due" });
    expect(said(linesOf(dayOrder([long, due(2), due(3), ...rest], true)))).toEqual(["long", "due3", "1 more to check out", "now", "next"]);
    const together = ["a", "b", "c", "d"].map((id) => row(id, "09:00", "10:00", { status: "completed", place: "due" }));
    for (const day of [together, [...together].reverse()]) {
      const order = dayOrder(day, true);
      expect(said(linesOf(order)).slice(0, 3).sort()).toEqual(["2 more to check out", "c", "d"]);
      expect(said(linesOf(order))[2]).toBe("2 more to check out");
    }
  });
  it("the line says which warnings stand behind it, and what could not be read", () => {
    const day = dayOrder([due(1, { warnings: ["allergy", "pinned note"] }), due(2, { unread: true }), due(3, { warnings: ["caution"] }), due(4, { warnings: ["caution"] }), ...rest], true);
    expect(said(linesOf(day))[2]).toBe("2 more to check out, 1 with an allergy or pinned note, 1 with records that could not be read");
  });
  it("one that is paid while the line is open stays where it is, and closing the line sorts it", () => {
    const opened = morning(4);
    const folds = foldsAtOpening(opened, true);
    const open: FoldsShown = { waiting: true, finished: false };
    const paid = opened.map((r) => (r.id === "due1" ? { ...r, place: "done" as const } : r));
    expect(said(linesOf(paid, open, true, folds))).toEqual(["due3", "due4", "1 more to check out", "due1", "due2", "now", "next"]);
    expect(said(linesOf(paid, CLOSED, true, folds)), "closed, it stands with the finished ones").toEqual(["due3", "due4", "1 more to check out", "now", "next", "1 visit finished"]);
    expect(said(linesOf(paid, open, true, sortFold(folds, "waiting", paid))), "and it does not come back").toEqual(["due3", "due4", "1 more to check out", "due2", "now", "next", "1 visit finished"]);
    const nothingLeft = opened.map((r) => (r.place === "due" ? { ...r, place: "done" as const } : r));
    expect(said(linesOf(nothingLeft, open, true, folds))[2]).toBe("No more to check out");
  });
  it("a visit that becomes due after the page was opened does not go behind the line by itself", () => {
    const opened = morning(3);
    const later = opened.map((r) => (r.id === "now" ? { ...r, status: "completed" as const, place: "due" as const } : r));
    expect(said(linesOf(later, CLOSED, true, foldsAtOpening(opened, true)))).toEqual(["due2", "due3", "1 more to check out", "now", "next"]);
  });
  it("Jump to now never points at a visit behind the line", () => {
    const opened = morning(3);
    const paid = opened.map((r) => (["due2", "due3"].includes(r.id) ? { ...r, place: "done" as const } : r));
    expect(anchorRow(paid, linesOf(paid, CLOSED, true, foldsAtOpening(opened, true)), true)?.id).toBe("now");
  });
});
