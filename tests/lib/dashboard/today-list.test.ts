import { describe, expect, it } from "vitest";
import {
  anchorRow, dayOrder, finishedLabel, finishedRows, isRowOpen, keepOrder, openByDefault, openingRows, rowsAt, type TodayRow,
} from "@/lib/dashboard/today-list";

const at = (hhmm: string) => `2026-11-02T${hhmm}:00.000Z`;
const NOW = Date.parse(at("12:00"));
const row = (id: string, start: string, end: string, over: Partial<TodayRow> = {}): TodayRow => ({
  id, startsAt: at(start), endsAt: at(end), status: "confirmed", isCurrent: false, isNext: false, started: Date.parse(at(start)) <= NOW, place: "ahead", hasWarning: false, ...over,
});
const ids = (set: ReadonlySet<string>) => [...set];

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
    row("done", "08:00", "09:00", { status: "completed", place: "done", hasWarning: true }),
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
    expect(anchorRow(dayOrder(day, true), true)?.id).toBe("unpaid");
    expect(anchorRow([day[0]!, day[6]!], true)?.id).toBe("next");
    expect(anchorRow([day[0]!, day[3]!], true)).toBeNull();
    expect(anchorRow([], true)).toBeNull();
    expect(anchorRow(day, false)).toBeNull();
  });
  it("once shown, the order stays: a new visit takes its place, a removed one leaves", () => {
    expect(keepOrder(["b", "c", "a"], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(keepOrder(["x", "b", "y", "a"], ["a", "b", "c"])).toEqual(["x", "a", "b", "y"]);
    expect(keepOrder([], ["a"])).toEqual([]);
  });
});

describe("the finished visits", () => {
  const done = (id: string, over: Partial<TodayRow> = {}) => row(id, "08:00", "09:00", { status: "completed", place: "done", ...over });
  const day = [done("a", { hasWarning: true }), done("b"), row("c", "13:00", "14:00", { hasWarning: true })];
  it("fold together, also a single one, and only today", () => {
    expect(ids(finishedRows(day, true))).toEqual(["a", "b"]);
    expect(ids(finishedRows([day[1]!, day[2]!], true))).toEqual(["b"]);
    expect(ids(finishedRows(day, false))).toEqual([]);
  });
  it("say how many carry a warning, so none disappears without a word", () => {
    expect(finishedLabel(day, new Set(["a", "b"]))).toBe("2 visits finished, 1 with an allergy or caution");
    expect(finishedLabel(day, new Set(["b"]))).toBe("1 visit finished");
    expect(finishedLabel([day[0]!, day[1]!], new Set(["a", "b"]))).toBe("All 2 visits finished, 1 with an allergy or caution");
  });
});
