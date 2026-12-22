// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LineChart } from "@/app/(app)/financials/analytics/charts";
import { Donut } from "@/components/charts/donut";
import { TrendChart } from "@/components/charts/trend-chart";
import { MetricTile, MetricTileSkeleton, type MetricTileFoot } from "@/components/ui/metric-tile";
import { Progress } from "@/components/ui/progress";
import { RankBars } from "@/components/ui/rank-bars";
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
const readout = () => host.querySelector("[data-chart-readout]")!.textContent!.replace(/\s+/g, " ").trim();
const hover = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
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

describe("RankBars", () => {
  const rows = [{ key: "a", label: "Face", value: 200 }, { key: "b", label: "Body", value: null }];

  it("rows are text without an opener and buttons with one", () => {
    show(createElement(RankBars, { rows, format: String }));
    expect(host.querySelector("a,button")).toBeNull();
    const onPick = vi.fn();
    show(createElement(RankBars, { rows, format: String, onPick }));
    act(() => host.querySelectorAll("button")[1]!.click());
    expect(onPick).toHaveBeenCalledWith("b");
  });

  it("an unknown value has words and no bar", () => {
    show(createElement(RankBars, { rows, format: String }));
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(host.textContent).toContain("BodyNot available");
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

describe("TrendChart", () => {
  const data = [
    { key: "2026-10", label: "Oct 2026", values: [1000, 400] },
    { key: "2026-11", label: "Nov 2026", values: [null, null] },
    { key: "2026-12", label: "Dec 2026", values: [500, 200] },
  ];
  const series = [{ name: "Money in", tone: "positive" as const }, { name: "Spending", tone: "attention" as const }];
  const months = () => [...host.querySelectorAll("button")];

  it("answers the pointer, the keyboard and a tap with the same words it announces", () => {
    const onPick = vi.fn();
    show(createElement(TrendChart, { data, series, format: { currency: "CAD" }, onPick }));
    expect(readout()).toBe("Dec 2026Money in $5.00Spending $2.00");
    hover(months()[0]!);
    expect(readout()).toBe("Oct 2026Money in $10.00Spending $4.00");
    expect(months()[0]!.getAttribute("aria-label")).toBe("Oct 2026: Money in $10.00, Spending $4.00");
    act(() => months()[1]!.focus());
    expect(readout()).toBe("Nov 2026Money in not availableSpending not available");
    act(() => months()[2]!.click());
    expect(readout()).toContain("Dec 2026");
    expect(onPick).toHaveBeenCalledWith("2026-12");
  });

  it("keeps the same bar when its value changes, so it can ease", () => {
    show(createElement(TrendChart, { data, series, format: String }));
    const bar = months()[0]!.querySelector<HTMLElement>('[data-bar="Money in"]')!;
    const before = bar.style.clipPath;
    show(createElement(TrendChart, { data: [{ ...data[0]!, values: [200, 400] }, ...data.slice(1)], series, format: String }));
    expect(months()[0]!.querySelector('[data-bar="Money in"]')).toBe(bar);
    expect(bar.style.clipPath).not.toBe(before);
  });

  it("draws no bar for a month it does not know", () => {
    show(createElement(TrendChart, { data, series, format: String }));
    expect(months().map((m) => m.querySelectorAll("[data-bar]").length)).toEqual([2, 0, 2]);
  });

  it("puts whole numbers on the axis when it counts things", () => {
    show(createElement(TrendChart, { data: [{ key: "m", label: "Mon", values: [5] }, { key: "t", label: "Tue", values: [1] }], series: [{ name: "Visits", tone: "result" }], format: { one: "visit", many: "visits" } }));
    expect(readout()).toBe("TueVisits 1 visit");
    expect(host.textContent).toContain("86420");
  });

  it("a month with somewhere to go is a link", () => {
    show(createElement(TrendChart, { data: [{ ...data[0]!, href: "/financials?month=2026-10" }], series, format: String }));
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/financials?month=2026-10");
    expect(host.querySelector("button")).toBeNull();
  });
});

describe("Donut", () => {
  it("names the part under the pointer on the ring itself", () => {
    show(createElement(Donut, { parts: [{ key: "a", label: "Rent", value: 75, tone: "result" }, { key: "b", label: "Travel", value: 25, tone: "positive" }], total: 100, format: { one: "visit", many: "visits" }, centerLabel: "Total" }));
    const ring = host.querySelector("svg")!;
    ring.getBoundingClientRect = () => ({ left: 0, top: 0, width: 120, height: 120 }) as DOMRect;
    const centre = () => ring.nextElementSibling!.textContent;
    const move = (clientX: number, clientY: number) => act(() => { ring.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY, bubbles: true })); });
    expect(centre()).toBe("Total100 visits");
    move(108, 60);
    expect(centre()).toBe("75.0%75 visits");
    move(26, 26);
    expect(centre()).toBe("25.0%25 visits");
    move(60, 60);
    expect(centre()).toBe("Total100 visits");
  });
});

describe("Business analytics LineChart", () => {
  const points = [{ key: "1", label: "1 Nov", value: 3 }, { key: "2", label: "2 Nov", value: 5 }, { key: "3", label: "3 Nov", value: 1 }];
  const chart = (openData = false) =>
    createElement(LineChart, { idPrefix: "t", title: "Completed visits", caption: "Each day.", valueHeading: "Visits", currentName: "November", previousName: "October", points, previous: [4, 0], formatValue: (v: number) => `${v} ${v === 1 ? "visit" : "visits"}`, formatTick: String, openData });
  const slider = () => host.querySelector<HTMLInputElement>('input[type="range"]')!;

  it("one keyboard stop reads every point with the words on screen", () => {
    show(chart());
    expect(readout()).toBe("3 NovNovember 1 visitOctober not in the comparison period");
    expect(slider().getAttribute("aria-valuetext")).toBe("3 Nov: November 1 visit, October not in the comparison period");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "1");
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(readout()).toBe("2 NovNovember 5 visitsOctober 0 visits");
  });

  it("the pointer reads the nearest point", () => {
    show(chart());
    const area = slider().parentElement!;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 220 }) as DOMRect;
    act(() => { area.dispatchEvent(new MouseEvent("pointermove", { clientX: 90, bubbles: true })); });
    expect(readout()).toBe("1 NovNovember 3 visitsOctober 4 visits");
  });

  it("paper gets the plain key and no control", () => {
    show(chart(true));
    expect(slider()).toBeNull();
    expect(host.querySelector('[aria-label="Chart key"]')!.textContent).toBe("NovemberOctober");
  });
});
