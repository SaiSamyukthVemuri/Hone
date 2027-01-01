// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProbePicker } from "@/components/probe-picker";
import { ChartingViewContext } from "@/components/charting-view-context";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});
async function mount(view: "new" | "current") {
  const onChange = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, h(ProbePicker, { value: "", onChange }))));
  return onChange;
}
const text = () => document.body.textContent ?? "";
const press = (label: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click());

// The makes differ in material and size, so neither can be offered before the brand. The row says so instead of leaving a gap.
describe("the probe row says what comes next", () => {
  it("names material and size before a brand is chosen, then size before a material is chosen", async () => {
    const onChange = await mount("new");
    expect(text()).toContain("Material and sizeChoose a brand first");
    await press("Ballet");
    expect(text()).not.toContain("Choose a brand first");
    expect(text()).toContain("SizeChoose a material first");
    await press("Stainless steel");
    expect(text()).not.toContain("first");
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => /F4/.test(b.textContent ?? ""))!.click());
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("Classic keeps its rows as they were", async () => {
    await mount("current");
    expect(text()).not.toContain("Choose a");
    await press("Ballet");
    await press("Stainless steel");
    expect(text()).toContain("Probe");
    expect(text()).not.toContain("Size");
  });
});
