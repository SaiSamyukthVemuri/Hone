// @vitest-environment jsdom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { ChartingViewContext } from "@/components/charting-view-context";
import type { BlockArea } from "@/lib/sessions/block-areas";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let saved: BlockArea[] = [];
// Two chips to a line, as on a narrow phone. jsdom has no layout of its own.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    const chips = [...(this.closest("[data-region]")?.querySelectorAll("[data-area-choice]") ?? [])];
    return Math.floor(chips.indexOf(this) / 2) * 40;
  });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function mount(start: BlockArea[]) {
  function Editor() {
    const [areas, setAreas] = useState(start);
    saved = areas;
    return h(MultiAreaEditor, { value: areas, onChange: setAreas, idPrefix: "t" });
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } }, h(Editor))));
}
const chip = (area: string) => document.querySelector<HTMLButtonElement>(`[data-area-choice="${area}"]`)!;
const row = (area: string) => document.querySelector<HTMLElement>(`[data-testid="area-row-${area}"]`);
const side = (area: string, lat: string) => document.querySelector<HTMLButtonElement>(`[data-testid="laterality-${area}-${lat}"]`)!;
const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const click = (el: HTMLElement) => act(async () => el.click());

describe("the side of a chosen area", () => {
  it("opens under the line that holds the area, before the next line of areas", async () => {
    await mount([]);
    await click(chip("Chin"));
    expect(follows(chip("Chin"), row("Chin")!)).toBe(true);
    expect(follows(row("Chin")!, chip("Jawline")), "Jawline is on the next line, so it stays below").toBe(true);
    await click(chip("Neck"));
    expect(follows(chip("Ears"), row("Neck")!), "Ears shares the last line with Neck").toBe(true);
  });

  it("separates the side for one area from the action that changes every area", async () => {
    await mount([{ area: "Chin", laterality: "left" }]);
    const all = () => document.querySelector('[data-area-side="all"]');
    expect(all()).toBeNull();
    await click(chip("Neck"));
    for (const area of ["Chin", "Neck"]) {
      expect(chip(area).getAttribute("aria-pressed")).toBe("true");
      expect(row(area)!.querySelector(`[role="group"][aria-label="Side for ${area}"]`)).not.toBeNull();
    }
    expect(all()!.textContent).toContain("Apply to all 2 areas");
    await click(row("Neck")!.querySelector<HTMLButtonElement>('[aria-label="Remove Neck"]')!);
    expect(all()).toBeNull();
    expect(saved).toEqual([{ area: "Chin", laterality: "left" }]);
  });

  it("a side nobody chose is stored as before and is marked as no side, so it can be shown calmly", async () => {
    await mount([]);
    await click(chip("Chin"));
    expect(saved).toEqual([{ area: "Chin", laterality: "not_applicable" }]);
    expect(side("Chin", "not_applicable").getAttribute("aria-pressed")).toBe("true");
    const marked = [...row("Chin")!.querySelectorAll("[data-side-none]")];
    expect(marked).toEqual([side("Chin", "not_applicable")]);
    await click(side("Chin", "left"));
    expect(saved).toEqual([{ area: "Chin", laterality: "left" }]);
    await click(side("Chin", "not_applicable"));
    expect(saved).toEqual([{ area: "Chin", laterality: "not_applicable" }]);
  });

  it("reads left, midline, right, bilateral, and each area keeps its own side", async () => {
    await mount([]);
    await click(chip("Chin"));
    await click(chip("Upper lip"));
    expect([...row("Chin")!.querySelectorAll("[data-side-options] button")].map((b) => b.textContent)).toEqual(["Left", "Midline", "Right", "Bilateral", "N/A"]);
    await click(side("Chin", "midline"));
    await click(side("Upper lip", "bilateral"));
    expect(saved).toEqual([{ area: "Chin", laterality: "midline" }, { area: "Upper lip", laterality: "bilateral" }]);
    expect(side("Chin", "midline").getAttribute("aria-pressed")).toBe("true");
    expect(side("Upper lip", "midline").getAttribute("aria-pressed")).toBe("false");
  });

  it("puts one side on every area in a single tap, and a removed area gives its chip back", async () => {
    await mount([{ area: "Chin", laterality: "left" }, { area: "Back", laterality: "right" }, { area: "Outer ankle", laterality: "right" }]);
    await click(document.querySelector<HTMLButtonElement>('[data-testid="apply-all-bilateral"]')!);
    expect(saved.map((a) => a.laterality)).toEqual(["bilateral", "bilateral", "bilateral"]);
    expect(chip("Chin").disabled).toBe(true);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Remove Chin"]')!);
    expect(row("Chin")).toBeNull();
    expect(chip("Chin").disabled).toBe(false);
    expect(row("Outer ankle"), "an area that is not in the list keeps its own controls").not.toBeNull();
  });
});
