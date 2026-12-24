// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MetricTile, MetricTileSkeleton, type MetricTileFoot } from "@/components/ui/metric-tile";
import { Progress } from "@/components/ui/progress";
import { Trend } from "@/components/ui/trend";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
function show(el: Parameters<Root["render"]>[0]) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(el));
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; });

const HISTORY = { values: [1, 3, 2], label: "Money in over the last 3 months" };

describe("MetricTile", () => {
  it("is a link when it goes somewhere", () => {
    show(createElement(MetricTile, { label: "Money in", value: "$12.00", href: "/financials" }));
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/financials");
  });

  it("is a button when it opens something on the page", () => {
    const onClick = vi.fn();
    show(createElement(MetricTile, { label: "Money in", value: "$12.00", onClick }));
    act(() => host.querySelector("button")!.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is plain text that never reacts to the pointer when it opens nothing", () => {
    show(createElement(MetricTile, { label: "Money in", value: "$12.00", change: { bp: 500 }, history: HISTORY }));
    expect(host.querySelector("a,button,[tabindex]")).toBeNull();
    expect(host.innerHTML).not.toMatch(/hover:|active:|cursor-pointer/);
    expect(host.textContent).toContain("Up 5.0%");
  });

  it("says an unknown figure is not available, with no change, line or zero", () => {
    show(createElement(MetricTile, { label: "Still owed", value: null, unavailable: "The list could not be read.", change: { bp: 0 }, history: HISTORY }));
    expect(host.textContent).toBe("Still owedNot availableThe list could not be read.");
    expect(host.querySelector("svg")).toBeNull();
  });

  it("draws a short history as bars, with an empty day as a mark and not a gap", () => {
    show(createElement(MetricTile, { label: "Booked time", value: "3 h", tone: "result", history: { values: [60, 0, 120], label: "Booked each day", shape: "bars" } }));
    const bars = [...host.querySelectorAll('svg[aria-label="Booked each day"] rect')];
    expect(bars).toHaveLength(3);
    const heights = bars.map((b) => Number(b.getAttribute("height")));
    expect(heights[1]).toBeGreaterThan(0);
    expect(heights[1]).toBeLessThan(heights[0]!);
    expect(heights[0]! * 2).toBeCloseTo(heights[2]!);
    expect(bars[1]!.getAttribute("fill")).not.toBe(bars[0]!.getAttribute("fill"));
  });

  it("draws progress as a named bar, with a word beside the label", () => {
    show(createElement(MetricTile, { label: "Appointments today", aside: "1 no-show", value: "4 booked", tone: "positive", progress: { shareBp: 7500, label: "Day progress" } }));
    expect(host.querySelector('[role="progressbar"][aria-label="Day progress"]')?.getAttribute("aria-valuenow")).toBe("75");
    expect(host.textContent).toBe("Appointments today1 no-show4 booked");
  });

  it.each(["regular", "compact"] as const)("a %s tile keeps the same room under its figure while loading, loaded, empty and unavailable", (size) => {
    const room = () => host.firstElementChild!.lastElementChild!.className.split(" ").filter((c) => c.includes("min-h-")).sort().join(" ");
    const loaded = { history: { note: "Today 3 h", history: HISTORY }, change: { change: { bp: 500 } }, note: { note: "Last 7 days" }, progress: { progress: { shareBp: 5000, label: "Day progress" } } };
    for (const foot of ["history", "change", "note", "progress"] satisfies MetricTileFoot[]) {
      show(createElement(MetricTileSkeleton, { size, foot, label: "Label" }));
      const loading = room();
      expect(loading, foot).toMatch(/min-h-/);
      for (const state of [loaded[foot], {}, { value: null, unavailable: "Reload to try again." }]) {
        show(createElement(MetricTile, { label: "Label", value: "3", size, foot, ...state }));
        expect(room(), foot).toBe(loading);
      }
    }
  });

  it("shows a real zero as a figure", () => {
    show(createElement(MetricTile, { label: "Money in", value: "$0.00" }));
    expect(host.textContent).toBe("Money in$0.00");
  });
});

describe("Trend", () => {
  it.each([[1240, true, "▲Up 12.4%"], [-190, false, "▼Down 1.9%"], [0, true, "No change"], [null, true, "No comparison"]] as const)("%s basis points", (bp, goodWhenUp, words) => {
    show(createElement(Trend, { bp, goodWhenUp }));
    expect(host.textContent).toBe(words);
  });
});

describe("Progress", () => {
  it("clamps what it draws and what it announces, and moves the same bar to a new value", () => {
    show(createElement(Progress, { shareBp: 2500, tone: "positive", label: "Used" }));
    const bar = host.querySelector('[role="progressbar"]')!;
    const fill = bar.firstElementChild as HTMLElement;
    expect([bar.getAttribute("aria-valuenow"), fill.style.clipPath]).toEqual(["25", "inset(0 75% 0 0 round 999px)"]);
    show(createElement(Progress, { shareBp: 13000, tone: "negative", label: "Used" }));
    expect(bar.firstElementChild).toBe(fill);
    expect([bar.getAttribute("aria-valuenow"), fill.style.clipPath]).toEqual(["100", "inset(0 0% 0 0 round 999px)"]);
  });
});
