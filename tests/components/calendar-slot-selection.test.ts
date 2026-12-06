// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SLOT_TOUCH_HOLD_MS, useSlotSelection } from "@/components/calendar/slot-selection";

// The shared press/drag/release selection (components/calendar/slot-selection). The owner Calendar uses it WITHOUT the touch opt-in, so a
// finger never selects there (PR #228); the receptionist desk opts in to long-press-then-drag.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(__dirname, "../..");

let root: Root;
let el: HTMLDivElement;
const onTap = vi.fn<(y: number) => void>();
const onRange = vi.fn<(a: number, b: number) => void>();

function Grid({ touch }: { touch: boolean }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const selection = useSlotSelection({ localY: y => y - (node?.getBoundingClientRect().top ?? 0), onTap, onRange, touch });
  return createElement("div", {
    ref: (element: HTMLDivElement | null) => { setNode(element); selection.touchRef(element); },
    "data-drag": selection.drag ? `${selection.drag.startY}-${selection.drag.currentY}` : "",
    ...selection.pointerHandlers,
  });
}
const grid = () => el.firstElementChild as HTMLDivElement;
function touch(type: string, y: number) {
  const point = { clientX: 0, clientY: y };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
  act(() => { grid().dispatchEvent(event); });
  return event;
}
function pointer(type: string, y: number, pointerType: string) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerType: { value: pointerType }, pointerId: { value: 1 } });
  act(() => { grid().dispatchEvent(event); });
}

beforeEach(() => {
  vi.useFakeTimers();
  onTap.mockReset(); onRange.mockReset();
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  el = document.createElement("div"); document.body.append(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.useRealTimers(); });

describe("owner configuration (no touch opt-in): PR #228 behaviour", () => {
  beforeEach(() => { act(() => root.render(createElement(Grid, { touch: false }))); });

  it("selects with the mouse: a click is a tap, a drag is a range", () => {
    pointer("pointerdown", 100, "mouse"); pointer("pointerup", 101, "mouse");
    pointer("pointerdown", 100, "mouse"); pointer("pointermove", 160, "mouse");
    expect(grid().dataset.drag).toBe("100-160");
    pointer("pointerup", 160, "mouse");
    expect(onTap.mock.calls).toEqual([[100]]);
    expect(onRange.mock.calls).toEqual([[100, 160]]);
  });

  it("ignores touch entirely: neither touch pointers nor a held finger select, and the scroll is never taken", () => {
    pointer("pointerdown", 100, "touch"); pointer("pointerup", 160, "touch");
    touch("touchstart", 100);
    act(() => { vi.advanceTimersByTime(SLOT_TOUCH_HOLD_MS * 2); });
    expect(grid().dataset.drag).toBe("");
    expect(touch("touchmove", 160).defaultPrevented).toBe(false);
    touch("touchend", 160);
    expect(onTap).not.toHaveBeenCalled();
    expect(onRange).not.toHaveBeenCalled();
  });

  it("is what DayColumn uses, with no touch opt-in and its mouse-only gate in place", () => {
    const dayColumn = readFileSync(path.join(ROOT, "app/(app)/calendar/DayColumn.tsx"), "utf8");
    const call = dayColumn.slice(dayColumn.indexOf("useSlotSelection({"), dayColumn.indexOf("});", dayColumn.indexOf("useSlotSelection({")));
    expect(call).toContain("onTap: openDraftAtY");
    expect(call).toContain("onRange: openDraftFromDrag");
    expect(call).not.toMatch(/touch/);
    expect(dayColumn).not.toMatch(/touchRef/);
  });
});

describe("desk configuration (touch opt-in): long press, then drag", () => {
  beforeEach(() => { act(() => root.render(createElement(Grid, { touch: true }))); });

  it("starts only after the hold, then takes the finger from the scroll and reports the range", () => {
    touch("touchstart", 100);
    act(() => { vi.advanceTimersByTime(SLOT_TOUCH_HOLD_MS - 1); });
    expect(grid().dataset.drag).toBe("");
    act(() => { vi.advanceTimersByTime(1); });
    expect(grid().dataset.drag).toBe("100-100");
    expect(touch("touchmove", 175).defaultPrevented).toBe(true);
    expect(touch("touchend", 175).defaultPrevented).toBe(true);
    expect(onRange.mock.calls).toEqual([[100, 175]]);
  });

  it("leaves a moving finger to the scroll and a quick tap to the target's own click", () => {
    touch("touchstart", 100);
    expect(touch("touchmove", 130).defaultPrevented).toBe(false);
    act(() => { vi.advanceTimersByTime(SLOT_TOUCH_HOLD_MS * 2); });
    touch("touchend", 130);
    touch("touchstart", 100);
    touch("touchend", 100);
    expect(onTap).not.toHaveBeenCalled();
    expect(onRange).not.toHaveBeenCalled();
  });
});
