import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { appointmentLanes, appointmentCollisionGroups, appointmentNeedsChooser, calendarCollisionGroups, calendarGroupNeedsChooser, chooserSummaryRows } from "@/lib/calendar/appointment-lanes";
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
