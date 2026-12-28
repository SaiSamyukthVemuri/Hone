// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { PeriodInspector } from "@/app/(app)/financials/analytics/period-inspector";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("inspects exact comparisons without substituting zero for missing dates or keeping stale values", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const periods = [{ label: "Mon", current: "$0", previous: "$42" }, { label: "Tue", current: "$9" }];
  const render = (count: number) => act(() => {
    root.render(createElement(PeriodInspector, {
      title: "Collected", left: "0%", right: "0%", top: "0%", bottom: "0%", periods: periods.slice(0, count),
    }));
  });
  render(2);
  const slider = host.querySelector<HTMLElement>('[role="slider"]')!;
  const press = (key: string) => act(() => {
    slider.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  });
  expect(slider.textContent).toBe("");
  press("Home");
  expect(slider.getAttribute("aria-valuetext")).toBe("Mon, $0, previous $42");
  press("ArrowRight");
  expect(slider.getAttribute("aria-valuetext")).toBe("Tue, $9");
  expect(slider.textContent).not.toContain("Previous");
  press("End");
  expect(slider.getAttribute("aria-valuenow")).toBe("2");
  render(1);
  expect(slider.getAttribute("aria-valuenow")).toBe("1");
  press("Escape");
  expect(slider.textContent).toBe("");
  render(0);
  expect(host.childElementCount).toBe(0);
  act(() => root.unmount());
});
