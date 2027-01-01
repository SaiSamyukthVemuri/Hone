// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Tabs as AnalyticsTabs } from "@/app/(app)/financials/analytics/analytics-tabs";
import { SEGMENT_COMPACT, SegmentedControl, segmentClass } from "@/components/ui/segmented-control";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
function mount(el: Parameters<Root["render"]>[0]) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(el));
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; });

describe("the touch floor (DESIGN.md law 5)", () => {
  const classes = (el: Parameters<typeof renderToStaticMarkup>[0]) =>
    [...new DOMParser().parseFromString(renderToStaticMarkup(el), "text/html").querySelectorAll('[class*="min-h-"]')].map((e) => e.className.split(/\s+/));
  const shorter = (c: string[]) => c.filter((x) => /^(pointer-fine|sm|md|lg):(min-)?h-/.test(x));
  const control = (compact?: boolean) =>
    createElement(SegmentedControl<"a" | "b">, { kind: "buttons", label: "Show", value: "a", onChange: () => {}, compact, items: [{ key: "a", label: "A" }, { key: "b", label: "B" }] });

  it("is 44px for every pointer unless the caller asks for the compact size", () => {
    expect(segmentClass(true).split(" ")).toContain("min-h-[44px]");
    expect(shorter(segmentClass(true).split(" "))).toEqual([]);
    expect(classes(control()).map(shorter)).toEqual([[], []]);
  });
  it("compact is for a fine pointer only: touch keeps 44px", () => {
    for (const c of classes(control(true))) {
      expect(c).toContain("min-h-[44px]");
      expect(shorter(c)).toEqual([SEGMENT_COMPACT]);
      expect(SEGMENT_COMPACT).toMatch(/^pointer-fine:/);
    }
  });
  it("the Analytics sections, which are page navigation, keep the floor", () => {
    const tabs = classes(createElement(AnalyticsTabs, { current: "Overview" }));
    expect(tabs.length).toBeGreaterThan(3);
    expect(tabs.flatMap(shorter)).toEqual([]);
  });
});

describe("SegmentedControl", () => {
  it("renders links in a named landmark and marks only the current one", () => {
    const html = renderToStaticMarkup(createElement(SegmentedControl<"day" | "week">, {
      kind: "links", label: "Calendar view", current: "week",
      items: [{ key: "day", label: "Day", href: "/calendar?view=day", "data-testid": "view-day" }, { key: "week", label: "Week", href: "/calendar?view=week" }],
    }));
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.querySelector("nav")?.getAttribute("aria-label")).toBe("Calendar view");
    const links = [...page.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/calendar?view=day", "/calendar?view=week"]);
    expect(links.map((a) => a.getAttribute("aria-current"))).toEqual([null, "page"]);
    expect(links[0]!.dataset.testid).toBe("view-day");
  });

  it("can be a named group whose current link says true", () => {
    const html = renderToStaticMarkup(createElement(SegmentedControl<"a">, { kind: "links", as: "group", currentIs: "true", label: "Chart shows", current: "a", items: [{ key: "a", label: "Money", href: "/a" }] }));
    expect(html).toMatch(/^<div[^>]*role="group"/);
    expect(html).toContain('aria-current="true"');
  });

  it("buttons report the pressed one and never submit a form around them", () => {
    const onChange = vi.fn();
    mount(createElement(SegmentedControl<"mine" | "all">, { kind: "buttons", label: "Whose", value: "mine", onChange, items: [{ key: "mine", label: "Mine" }, { key: "all", label: "Everyone" }] }));
    const [mine, all] = [...host.querySelectorAll("button")];
    expect([mine!.getAttribute("aria-pressed"), all!.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    expect(all!.type).toBe("button");
    act(() => all!.click());
    expect(onChange).toHaveBeenCalledWith("all");
  });

  it("tabs are one tab stop, and arrows, Home and End move the selection and the focus", () => {
    const items = (["a", "b", "c"] as const).map((key) => ({ key, label: key.toUpperCase(), id: `t-${key}`, controls: `p-${key}` }));
    function Tabs() {
      const [value, setValue] = useState<"a" | "b" | "c">("a");
      return createElement(SegmentedControl<"a" | "b" | "c">, { kind: "tabs", label: "Record", value, onChange: setValue, items });
    }
    mount(createElement(Tabs));
    const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    const selected = () => tabs().find((t) => t.getAttribute("aria-selected") === "true")!.textContent;
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    act(() => tabs()[0]!.focus());
    for (const [key, expected] of [["ArrowRight", "B"], ["End", "C"], ["ArrowRight", "A"], ["ArrowLeft", "C"], ["Home", "A"]] as const) {
      press(key);
      expect(selected(), key).toBe(expected);
      expect(document.activeElement!.textContent, key).toBe(expected);
    }
    expect(tabs()[0]!.getAttribute("aria-controls")).toBe("p-a");
  });
});
