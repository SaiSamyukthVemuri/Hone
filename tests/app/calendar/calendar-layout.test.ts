import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compile } from "tailwindcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CalendarColumnFrame, CalendarTimeRail } from "@/components/calendar/time-grid";
import { GRID_HEIGHT, HOUR_END, HOUR_START, ROW_HEIGHT_PX } from "@/app/(app)/calendar/calendar-constants";
import { appointmentLanes, appointmentCollisionGroups, appointmentNeedsChooser, calendarCollisionGroups, calendarGroupNeedsChooser, chooserSummaryRows } from "@/lib/calendar/appointment-lanes";

// PR B — calendar layout usability (layout-only; no booking logic). The calendar
// body now scrolls INTERNALLY (fits the viewport) with a sticky day header and a
// sticky-left time rail so hour labels stay visible while scrolling across days.
// vitest env is "node" (no DOM) → verified by source pins. Drag/positioning math
// lives in DayColumn and is unchanged (viewport-relative getBoundingClientRect).
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const PAGE = read("app/(app)/calendar/page.tsx");
const DAYCOL = read("app/(app)/calendar/DayColumn.tsx");
// The time rail moved, unchanged, into the shared grid (also drawn by the desk).
const RAIL = read("components/calendar/time-grid.tsx");

describe("A. desktop — calendar body scrolls internally (not the whole page)", () => {
  it("the grid scroll container is height-bounded + ONE clean vertical scroll (no horizontal)", () => {
    // PR B: single vertical scroll; the horizontal-scroll machinery is gone.
    expect(PAGE).toMatch(/max-h-\[calc\(100dvh-13rem\)\][^"]*overflow-y-auto/);
    expect(PAGE).not.toMatch(/max-h-\[calc\(100dvh-13rem\)\][^"]*overflow-x-auto/);
  });
  it("the day-of-week header row is sticky at the top", () => {
    // PR B: no more min-w-[760px] forcing — columns flex (minmax(0,1fr)).
    expect(PAGE).toMatch(/className="sticky top-0 z-20 grid grid-cols-\[60px_repeat\(7/);
  });
  it("no desktop horizontal min-width forcing remains", () => {
    expect(PAGE).not.toMatch(/min-w-\[840px\]/);
    expect(PAGE).not.toMatch(/min-w-\[760px\]/);
  });
});

describe("B. mobile — time rail stays visible while scrolling across days", () => {
  it("the time rail is sticky-left with an opaque background + z above cards", () => {
    expect(PAGE).toMatch(/className="sticky left-0 z-30 border-r border-neutral-200 bg-white/);
  });
  it("the header corner cell is sticky-left too (stays in the top-left corner)", () => {
    expect(PAGE).toMatch(/<div className="sticky left-0 z-30 border-r[^"]*bg-neutral-50[^"]*" \/>/);
  });
  it("the sticky rail still establishes the positioning context for absolute hour labels", () => {
    // sticky (a positioned value) preserves the containing block; the hour-label
    // top offsets are UNCHANGED (same row math as DayColumn).
    expect(RAIL).toMatch(/top: \(h - HOUR_START\) \* 2 \* ROW_HEIGHT_PX/);
    expect(RAIL).toMatch(/style=\{\{ height: GRID_HEIGHT \}\}/);
  });
});

describe("the shared time rail (components/calendar/time-grid)", () => {
  it("is what the calendar page renders in BOTH Week and team Day, with each view's own sticky layer", () => {
    expect(PAGE.match(/<CalendarTimeRail /g)).toHaveLength(2);
    const week = PAGE.slice(PAGE.indexOf("grid grid-cols-[60px_repeat(7,_minmax(0,1fr))]"));
    expect(week.indexOf('<CalendarTimeRail className="sticky left-0 z-30 ')).toBeGreaterThan(-1);
    const team = PAGE.slice(PAGE.indexOf('<div className="grid" style={{ gridTemplateColumns: gridColumns }}>'));
    expect(PAGE.indexOf('<div className="grid" style={{ gridTemplateColumns: gridColumns }}>')).toBeGreaterThan(-1);
    expect(team.indexOf('<CalendarTimeRail className="sticky left-0 z-[15] ')).toBeGreaterThan(-1);
    expect(team.indexOf("<CalendarTimeRail")).toBeLessThan(team.indexOf("<DayColumn"));
  });
  it("places each hour label at (h - HOUR_START) * 2 * ROW_HEIGHT_PX and is GRID_HEIGHT tall (rendered, not spelled)", () => {
    const html = renderToStaticMarkup(createElement(CalendarTimeRail, { className: "sticky left-0" }));
    const rail = html.match(/^<div data-calendar-time-rail="" class="sticky left-0" style="height:(\d+)px">/);
    expect(Number(rail?.[1])).toBe(GRID_HEIGHT);
    const labels = [...html.matchAll(/<div style="top:(\d+)(?:px)?;height:(\d+)px"[^>]*>([^<]+)<\/div>/g)];
    expect(labels).toHaveLength(HOUR_END - HOUR_START);
    labels.forEach(([, top, height], i) => {
      expect(Number(top)).toBe(i * 2 * ROW_HEIGHT_PX);
      expect(Number(height)).toBe(2 * ROW_HEIGHT_PX);
    });
    expect(labels[0][3]).toBe("6 AM");
    expect(labels.at(-1)?.[3]).toBe("10 PM");
  });
});

describe("the shared column frame (components/calendar/time-grid)", () => {
  const frame = (isToday: boolean) => renderToStaticMarkup(createElement(CalendarColumnFrame, { isToday }));
  it("every column is GRID_HEIGHT tall with the neutral-300 separator; only today's carries the sky wash", () => {
    for (const isToday of [true, false]) {
      const html = frame(isToday);
      expect(html).toMatch(new RegExp(`^<div class="relative border-l border-neutral-300 dark:border-neutral-700" style="height:${GRID_HEIGHT}px">`));
      expect(html.includes("bg-sky-200/60 dark:bg-sky-900/40")).toBe(isToday);
    }
  });
  it("draws one hour or half-hour line per row", () => {
    expect(frame(false).match(/absolute inset-x-0 border-b /g)).toHaveLength(GRID_HEIGHT / ROW_HEIGHT_PX);
  });
});

describe("drag / positioning math is preserved (DayColumn untouched)", () => {
  it("pointer math still reads viewport-relative getBoundingClientRect", () => {
    expect(DAYCOL).toMatch(/getBoundingClientRect\(\)/);
  });
  it("appointment/block cards still position by minute offset (unchanged)", () => {
    expect(DAYCOL).toMatch(/startMinutesFromGridTop/);
    expect(DAYCOL).toMatch(/const localTime = localTimeString\(start, tz\); \/\/ 24h/);
  });
  it("drag overlay still positioned by top/height, not by any label", () => {
    expect(DAYCOL).toMatch(/style=\{\{ top: overlay\.top, height: overlay\.height \}\}/);
  });
});

describe("layout-only: no booking/server logic in the calendar page change", () => {
  it("the page change does not add booking/action/slot logic", () => {
    // page.tsx renders the grid; the layout change must not introduce booking calls
    expect(PAGE).not.toMatch(/bookAppointmentForClientAction|getAvailableSlots|allow_outside_availability|fetchSlotsForClientBookingAction/);
  });
});


describe("fine-pointer appointment collision layout", () => {
  it("gives five same-instant cards distinct nonoverlapping horizontal lanes", () => {
    const cards = Array.from({ length: 5 }, (_, index) => ({ id: String(index), top: 840, height: 28 }));
    const lanes = appointmentLanes(cards);
    expect(lanes.size).toBe(5);
    expect(new Set([...lanes.values()].map((lane) => lane.column)).size).toBe(5);
    for (const lane of lanes.values()) {
      expect(lane.columns).toBe(5);
      expect(lane.column).toBeGreaterThanOrEqual(0);
      expect(lane.column).toBeLessThan(lane.columns);
    }
  });
  it("keeps disjoint and exactly adjacent rendered intervals full-width", () => {
    const lanes = appointmentLanes([
      { id: "a", top: 0, height: 28 },
      { id: "b", top: 28, height: 28 },
      { id: "c", top: 90, height: 28 },
    ]);
    expect([...lanes.values()]).toEqual(Array(3).fill({ column: 0, columns: 1 }));
  });
  it("shares a stable lane count across partial/bridge overlaps and reuses a free lane", () => {
    const lanes = appointmentLanes([
      { id: "a", top: 0, height: 30 },
      { id: "b", top: 20, height: 30 },
      { id: "c", top: 40, height: 30 },
    ]);
    expect(lanes.get("a")).toEqual({ column: 0, columns: 2 });
    expect(lanes.get("b")).toEqual({ column: 1, columns: 2 });
    expect(lanes.get("c")).toEqual({ column: 0, columns: 2 });
  });
  it("is deterministic under input permutation without mutating input", () => {
    const cards = [{ id: "b", top: 0, height: 28 }, { id: "a", top: 0, height: 28 }];
    const original = structuredClone(cards);
    expect([...appointmentLanes(cards)]).toEqual([...appointmentLanes([...cards].reverse())]);
    expect(cards).toEqual(original);
    expect(appointmentLanes([]).size).toBe(0);
  });
  it("wires lanes to the original appointment preview without changing vertical or booking behavior", () => {
    expect(DAYCOL).toContain("appointmentLanes(positionedAppointments.map");
    expect(DAYCOL).toContain("{ appointment: a, start, top, height }");
    expect(DAYCOL).toContain("onClick={() => setPreview(a)}");
    expect(DAYCOL).toContain('"--appointment-lane-left"');
    expect(DAYCOL).toContain('"--appointment-lane-right"');
  });
  it("compiles lane offsets ONLY under fine-pointer media; coarse keeps original four-pixel insets", async () => {
    const classes = ["left-1", "right-1",
      "pointer-fine:left-[var(--appointment-lane-left)]",
      "pointer-fine:right-[var(--appointment-lane-right)]"];
    for (const value of classes) expect(DAYCOL).toContain(value);
    const compiler = await compile("@theme { --spacing: 0.25rem; } @tailwind utilities;");
    const css = compiler.build(classes);
    expect(css).toContain(".left-1 {\n  left: calc(var(--spacing) * 1);\n}");
    expect(css).toContain(".right-1 {\n  right: calc(var(--spacing) * 1);\n}");
    expect(css.match(/@media \(pointer: fine\)/g)).toHaveLength(2);
    expect(css).toMatch(/@media \(pointer: fine\) \{\s+left: var\(--appointment-lane-left\);\s+\}/);
    expect(css).toMatch(/@media \(pointer: fine\) \{\s+right: var\(--appointment-lane-right\);\s+\}/);
  });
});


describe("coarse-pointer rendered collision ranges", () => {
  it("groups five equal appointments into one full-height target with every original id", () => {
    expect(appointmentCollisionGroups(Array.from({ length: 5 }, (_, i) => ({ id: String(i), top: 840, height: 28 })))).toEqual([
      { ids: ["0", "1", "2", "3", "4"], top: 840, height: 44 },
    ]);
  });
  it("groups adjacent short cards using actual44px targets and preserves the ENTIRE occupied span", () => {
    expect(appointmentCollisionGroups([
      { id: "a", top: 0, height: 28 }, { id: "b", top: 30, height: 28 }, { id: "c", top: 60, height: 28 },
    ])).toEqual([{ ids: ["a", "b", "c"], top: 0, height: 104 }]);
  });
  it("keeps separated or exactly44px-adjacent singletons and long duration geometry", () => {
    expect(appointmentCollisionGroups([
      { id: "a", top: 0, height: 28 }, { id: "b", top: 44, height: 28 }, { id: "c", top: 100, height: 120 },
    ])).toEqual([
      { ids: ["a"], top: 0, height: 44 }, { ids: ["b"], top: 44, height: 44 }, { ids: ["c"], top: 100, height: 120 },
    ]);
  });
  it("does not mutate appointments/rectangles and is deterministic under permutations", () => {
    const rectangles = [{ id: "b", top: 0, height: 28 }, { id: "a", top: 0, height: 28 }];
    const original = structuredClone(rectangles);
    expect(appointmentCollisionGroups(rectangles)).toEqual(appointmentCollisionGroups([...rectangles].reverse()));
    expect(rectangles).toEqual(original);
    expect(appointmentCollisionGroups([])).toEqual([]);
  });
  it("only selected compact lanes render; the chooser is never CSS-hidden by a fine primary pointer", async () => {
    expect(DAYCOL).toContain("hidden pointer-fine:block absolute");
    expect(DAYCOL).not.toContain("pointer-fine:hidden absolute");
    expect(DAYCOL).toContain('window.matchMedia("(pointer: fine)")');
    expect(DAYCOL).toContain('window.matchMedia("(any-pointer: coarse)")');
    expect(DAYCOL).toContain('coarse.addEventListener("change", measure)');
    expect(DAYCOL).toContain('coarse.removeEventListener("change", measure)');
    expect(DAYCOL).toContain("new ResizeObserver(measure)");
    expect(DAYCOL).toContain("observer.observe(column)");
    expect(DAYCOL).toContain("observer.disconnect()");
    expect(DAYCOL).toContain("calendarGroupNeedsChooser(group, columnLayout, lanes)");
    expect(DAYCOL).toContain("if (chooserIds.has(a.id)) return null");
    expect(DAYCOL).toContain("chooserGroups.map");
    const c = await compile("@tailwind utilities;");
    const css = c.build(["hidden", "pointer-fine:block", "min-h-[44px]", "min-w-[44px]"]);
    expect(css).toContain("min-height: 44px;");
    expect(css).toContain("min-width: 44px;");
    expect(css).toMatch(/\.hidden \{\s+display: none;/);
    expect(css).toMatch(/@media \(pointer: fine\) \{\s+display: block;/);
  });
});

describe("hybrid input and dense-lane chooser safety", () => {
  const fine = { finePointer: true, anyCoarsePointer: false, columnWidth: 500, columns: 5 };
  it("keeps the chooser available on a hybrid fine-primary touchscreen even when lanes are wide", () => {
    expect(appointmentNeedsChooser(fine)).toBe(false);
    expect(appointmentNeedsChooser({ ...fine, anyCoarsePointer: true })).toBe(true);
  });
  it("uses the chooser for coarse or unknown pointers without inventing compact capability", () => {
    expect(appointmentNeedsChooser({ ...fine, finePointer: false, anyCoarsePointer: true })).toBe(true);
    expect(appointmentNeedsChooser({ ...fine, finePointer: false })).toBe(true);
    expect(appointmentNeedsChooser({ ...fine, columnWidth: null })).toBe(true);
  });
  it("falls back before dense seven-day lanes become tiny or collapse after the existing insets", () => {
    expect(appointmentNeedsChooser({ ...fine, columnWidth: 128 })).toBe(true);
    expect(appointmentNeedsChooser({ ...fine, columnWidth: 80, columns: 20 })).toBe(true);
    expect(appointmentNeedsChooser({ ...fine, columnWidth: 259 })).toBe(true);
    expect(appointmentNeedsChooser({ ...fine, columnWidth: 260 })).toBe(false);
  });
  it("keeps known usable fine lanes and singletons compact", () => {
    expect(appointmentNeedsChooser(fine)).toBe(false);
    expect(appointmentNeedsChooser({ ...fine, columnWidth: 52, columns: 1 })).toBe(false);
  });
  it.each([0, -1, NaN, Infinity])("does not trust unmeasured/invalid width %s", columnWidth => {
    expect(appointmentNeedsChooser({ ...fine, columnWidth })).toBe(true);
  });
});


describe("appointment and timed-block rendered hit collisions", () => {
  const appointments = [{ id: "same-id", top: 120, height: 28 }];
  const blocks = [{ id: "same-id", top: 150, height: 28 }];
  it("groups the 44px rendered targets, not just disjoint clinical intervals or appointment IDs", () => {
    const before = structuredClone({ appointments, blocks });
    expect(calendarCollisionGroups(appointments, blocks)).toEqual([
      { ids: ["same-id", "block:same-id"], top: 120, height: 74 },
    ]);
    expect({ appointments, blocks }).toEqual(before);
    expect(calendarCollisionGroups([...appointments].reverse(), [...blocks].reverse())).toEqual(calendarCollisionGroups(appointments, blocks));
  });
  it.each([
    { finePointer: false, anyCoarsePointer: true, columnWidth: 300 },
    { finePointer: true, anyCoarsePointer: true, columnWidth: 500 },
    { finePointer: true, anyCoarsePointer: false, columnWidth: 500 },
    { finePointer: false, anyCoarsePointer: false, columnWidth: null },
  ])("uses a mixed chooser for every capability including wide desktop %j", layout => {
    const [group] = calendarCollisionGroups(appointments, blocks);
    expect(calendarGroupNeedsChooser(group, layout, appointmentLanes(appointments))).toBe(true);
  });
  it("leaves a lone timed block on its original edit control and keeps disjoint items apart", () => {
    const [block] = calendarCollisionGroups([], blocks);
    expect(calendarGroupNeedsChooser(block, { finePointer: false, anyCoarsePointer: true, columnWidth: 300 }, new Map())).toBe(false);
    expect(calendarCollisionGroups(appointments, [{ ...blocks[0], top: 164 }])).toHaveLength(2);
    expect(calendarCollisionGroups([], [{ id: "one", top: 120, height: 28 }, { id: "two", top: 150, height: 28 }])).toEqual([
      { ids: ["block:one", "block:two"], top: 120, height: 74 },
    ]);
  });
  it("wires the same mixed geometry into desktop while retaining exact edit and preview paths", () => {
    expect(DAYCOL).toContain("})), timedBlockRectangles)");
    expect(DAYCOL).toContain("if (chooserIds.has(timedBlockCollisionId(tb.id))) return null");
    expect(DAYCOL).toContain("onSelectBlock={(block) => setEditingBlock(block)}");
    expect(DAYCOL).toContain("onClick={() => setEditingBlock(tb)}");
    expect(DAYCOL).toContain("onClick={() => setPreview(a)}");
  });
});

describe("chooser button names the clients it stands for (iPad visibility)", () => {
  it("lists every client when the occupied span has room: three back-to-back 15-minute items", () => {
    const [group] = appointmentCollisionGroups([
      { id: "a", top: 240, height: 13 }, { id: "b", top: 255, height: 13 }, { id: "c", top: 270, height: 13 },
    ]);
    expect(group.ids).toEqual(["a", "b", "c"]);
    expect(chooserSummaryRows(group.ids.length, group.height)).toEqual({ shown: 3, more: 0 });
  });
  it("keeps a '+N more' row instead of dropping anyone silently when the span is short", () => {
    expect(chooserSummaryRows(5, 44)).toEqual({ shown: 1, more: 4 });
    expect(chooserSummaryRows(3, 44)).toEqual({ shown: 1, more: 2 });
  });
  it("count equal to capacity shows every row and never a '+1 more' (the exact-fit boundary)", () => {
    // height 74 leaves 66 px = 4 rows of 14 px; 44 leaves 36 px = 2 rows.
    expect(chooserSummaryRows(4, 74)).toEqual({ shown: 4, more: 0 });
    expect(chooserSummaryRows(2, 44)).toEqual({ shown: 2, more: 0 });
    expect(chooserSummaryRows(5, 74)).toEqual({ shown: 3, more: 2 });
    expect(chooserSummaryRows(3, 44)).toEqual({ shown: 1, more: 2 });
  });
  it("falls back to the count alone when not even a name plus a more-row fits", () => {
    expect(chooserSummaryRows(2, 20)).toEqual({ shown: 0, more: 2 });
    expect(chooserSummaryRows(4, 30)).toEqual({ shown: 0, more: 4 });
  });
  it.each([NaN, Infinity, 0, -5])("unknown geometry %s stays on the safe count-only path", height => {
    expect(chooserSummaryRows(3, height)).toEqual({ shown: 0, more: 3 });
  });
  it("never claims more rows shown than appointments exist and always accounts for all of them", () => {
    for (let count = 1; count <= 12; count++) for (const h of [44, 60, 74, 120, 300]) {
      const r = chooserSummaryRows(count, h);
      expect(r.shown + r.more).toBe(count);
      expect(r.shown).toBeLessThanOrEqual(count);
    }
  });
  it("the chooser still never loses the appointment-count accessible name or the existing selection path", async () => {
    const day = await import("node:fs").then(fs => fs.readFileSync("app/(app)/calendar/DayColumn.tsx", "utf8"));
    expect(day).toContain("`Choose from ${members.length} appointments`");
    expect(day).toContain("<OverlapSummaryRows members={members} height={group.height}");
    const chooser = await import("node:fs").then(fs => fs.readFileSync("app/(app)/calendar/AppointmentOverlapChooser.tsx", "utf8"));
    expect(chooser).toContain("chooserSummaryRows(members.length, height)");
  });
});
