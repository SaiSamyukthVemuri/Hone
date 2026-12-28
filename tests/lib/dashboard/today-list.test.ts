import { describe, expect, it } from "vitest";
import { aroundNow, isRowOpen, openByClock, openByDefault, openingRows, rowsAt, type TodayRow } from "@/lib/dashboard/today-list";

const at = (hhmm: string) => `2026-11-02T${hhmm}:00.000Z`;
const NOW = Date.parse(at("12:00"));
const row = (id: string, start: string, end: string, over: Partial<TodayRow> = {}): TodayRow => ({
  id, startsAt: at(start), endsAt: at(end), status: "confirmed", isMine: false, isCurrent: false, isNext: false, started: Date.parse(at(start)) <= NOW, ...over,
});

describe("which rows are open", () => {
  const nobody = () => false;
  it("Compact opens my visit that is on now and nothing else, Detailed opens what is not finished", () => {
    const now = { status: "confirmed", isMine: true, isCurrent: true } as const;
    expect(openByDefault(now, "compact")).toBe(true);
    for (const not of [{ isMine: false }, { isCurrent: false }]) {
      expect(openByDefault({ ...now, ...not }, "compact"), JSON.stringify(not)).toBe(false);
      expect(openByDefault({ ...now, ...not }, "detailed")).toBe(true);
    }
    for (const status of ["completed", "no_show", "cancelled"] as const) for (const view of ["compact", "detailed"] as const) expect(openByDefault({ ...now, status }, view), `${status} ${view}`).toBe(false);
  });
  it("Compact follows my visits by the clock, also one that runs already, and keeps the order in Everyone", () => {
    const visits = [row("mine", "12:00", "12:30", { isMine: true }), row("other", "12:00", "13:00"), row("later", "12:30", "13:00", { isMine: true })];
    const visible = (time: number) => {
      const rows = rowsAt(visits, time, true);
      expect(rows.map((r) => r.id)).toEqual(["mine", "other", "later"]);
      const byClock = openByClock([], rows, nobody);
      return rows.filter((r) => isRowOpen(r, "compact", openingRows(rows, "compact"), byClock)).map((r) => r.id);
    };
    expect(visible(NOW - 1)).toEqual([]);
    expect(visible(NOW)).toEqual(["mine"]);
    expect(visible(Date.parse(at("12:30")))).toEqual(["later"]);
    expect(visible(Date.parse(at("13:00")))).toEqual([]);
  });
  it("a visit that ends while somebody works in it stays open until they left it, and nothing else is opened that way", () => {
    const rows = [row("ended", "11:00", "12:00", { isMine: true }), row("on", "12:00", "13:00", { isMine: true, isCurrent: true }), row("other", "11:00", "12:00")];
    const everywhere = () => true;
    expect(openByClock(["ended"], rows, (id) => id === "ended")).toEqual(["ended", "on"]);
    expect(openByClock(["ended", "on"], rows, nobody)).toEqual(["on"]);
    expect(openByClock([], rows, everywhere)).toEqual(["on"]);
    const same = ["on"];
    expect(openByClock(same, rows, nobody), "the same answer redraws nothing").toBe(same);
  });
  it("a choice by hand counts more than the clock", () => {
    const mine = row("a", "11:30", "12:30", { isMine: true, isCurrent: true });
    expect(isRowOpen(mine, "compact", { a: false }, ["a"])).toBe(false);
    expect(isRowOpen({ ...mine, isCurrent: false }, "compact", { a: true }, [])).toBe(true);
  });
  it("the person's own choice wins over the default", () => {
    const current = row("a", "11:30", "12:30", { isCurrent: true });
    expect(isRowOpen(current, "detailed", { a: false }, [])).toBe(false);
    expect(isRowOpen(row("b", "09:00", "10:00", { status: "completed" }), "compact", { b: true }, [])).toBe(true);
    expect(isRowOpen(current, "compact", {}, [])).toBe(false);
  });
  it("what was open when the list opened stays open after the visit is completed", () => {
    const rows = [row("a", "11:30", "12:30", { isCurrent: true })];
    const open = openingRows(rows, "detailed");
    expect(open).toEqual({ a: true });
    expect(isRowOpen({ ...rows[0]!, status: "completed", isCurrent: false }, "detailed", open, [])).toBe(true);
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
  it("never opens a current visit on a different selected day, including an overnight visit", () => {
    const overnight = { ...row("late", "23:30", "23:59", { isMine: true }), endsAt: "2026-11-03T00:30:00.000Z" };
    const now = Date.parse("2026-11-03T00:10:00.000Z");
    const active = rowsAt([overnight], now, true);
    expect(openByClock([], active, () => false)).toEqual(["late"]);
    const prior = rowsAt(active, now, false);
    expect(prior[0]).toMatchObject({ started: true, isCurrent: false, isNext: false });
    expect(openByClock([], prior, () => false)).toEqual([]);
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

describe("which visits the screen opens around", () => {
  const visits = (...times: readonly string[]) => times.map((time) => {
    const [start, end] = time.split("-") as [string, string];
    return row(start, start, end, Date.parse(at(end)) <= NOW ? { status: "completed" } : {});
  });
  const around = (rows: readonly TodayRow[], isToday = true) => aroundNow(rowsAt(rows, NOW, isToday), isToday);
  it("the current visit, with one or two before it on top and the next client below", () => {
    expect(around(visits("08:00-09:00", "09:00-10:00", "10:00-11:00", "11:30-12:30", "13:00-14:00", "15:00-16:00"))).toEqual({ now: "11:30", tops: ["09:00", "10:00"], through: "13:00" });
  });
  it("with nobody here, the next client", () => {
    expect(around(visits("08:00-09:00", "09:00-10:00", "10:00-11:00", "13:00-14:00", "15:00-16:00"))).toEqual({ now: "13:00", tops: ["09:00", "10:00"], through: "15:00" });
  });
  it("after the last visit, the last one", () => {
    expect(around(visits("08:00-09:00", "09:00-10:00", "10:00-11:00"))).toEqual({ now: "10:00", tops: ["08:00", "09:00"], through: "10:00" });
  });
  it("before the first visit, the first one", () => {
    expect(around(visits("13:00-14:00", "15:00-16:00"))).toEqual({ now: "13:00", tops: ["13:00"], through: "15:00" });
    expect(around(visits("13:00-14:00"))).toEqual({ now: "13:00", tops: ["13:00"], through: "13:00" });
  });
  it("several at once: the one that came last, and as many of the others as the screen holds", () => {
    const rows = visits("08:00-09:00", "09:30-13:00", "09:45-10:15", "10:30-11:00", "11:15-12:15", "11:45-12:30", "12:30-13:00");
    expect(around(rows)).toEqual({ now: "11:45", tops: ["08:00", "09:30", "09:45", "10:30", "11:15"], through: "12:30" });
  });
  it("a no-show or a visit that was finished early is not the next client", () => {
    const [first, , last] = visits("11:30-12:30", "12:30-13:00", "14:00-15:00");
    expect(around([first!, row("gone", "12:30", "13:00", { status: "no_show" }), last!])).toEqual({ now: "11:30", tops: ["11:30"], through: "14:00" });
  });
  it("nothing on another day or on an empty one", () => {
    expect(around(visits("08:00-09:00", "13:00-14:00"), false)).toBeNull();
    expect(around([])).toBeNull();
  });
});
