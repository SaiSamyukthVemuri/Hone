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
  it("skips layout for an empty chart and measures only regions with side controls", async () => {
    const top = vi.spyOn(HTMLElement.prototype, "offsetTop", "get");
    await mount([]);
    expect(top).not.toHaveBeenCalled();
    await click(chip("Chin"));
    const face = chip("Chin").closest("[data-region]");
    expect(top.mock.instances.length).toBeGreaterThan(0);
    expect(top.mock.instances.every(el => el instanceof HTMLElement && el.closest("[data-region]") === face)).toBe(true);
    await click(chip("Back"));
    expect(row("Back")).not.toBeNull();
    expect(row("Chin")).not.toBeNull();
    expect(chip("Back").closest("[data-region]")).not.toBe(face);
    expect(document.querySelectorAll("[data-measure-areas]")).toHaveLength(2);
  });

  it("opens under the line that holds the area, before the next line of areas", async () => {
    await mount([]);
    await click(chip("Chin"));
    expect(follows(chip("Chin"), row("Chin")!)).toBe(true);
    expect(follows(row("Chin")!, chip("Jawline")), "Jawline is on the next line, so it stays below").toBe(true);
    await click(chip("Neck"));
    expect(follows(chip("Ears"), row("Neck")!), "Ears shares the last line with Neck").toBe(true);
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

it("moves keyboard focus to the new area's side and back to the same chip when removed", async () => {
  await mount([]);
  chip("Chin").focus();
  await click(chip("Chin"));
  expect(document.activeElement).toBe(side("Chin", "not_applicable"));
  const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove Chin"]')!;
  remove.focus();
  await click(remove);
  expect(document.activeElement).toBe(chip("Chin"));
});

it("keeps focus on the same side when the chips wrap onto another line", async () => {
  let measure = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(read: () => void) { measure = read; }
    observe() {}
    disconnect() {}
  });
  try {
    await mount([{ area: "Chin", laterality: "right" }]);
    const field = side("Chin", "right");
    field.focus();
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(0);
    act(() => measure());
    expect(follows(chip("Jawline"), row("Chin")!)).toBe(true);
    expect(document.activeElement).toBe(side("Chin", "right"));
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.areaChoice === "Jawline" ? 40 : 0;
    });
    act(() => measure());
    expect(follows(row("Chin")!, chip("Jawline"))).toBe(true);
    expect(document.activeElement).toBe(side("Chin", "right"));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("returns focus to the custom area toggle when removing an unlisted area", async () => {
  await mount([{ area: "Outer ankle", laterality: "right" }]);
  const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove Outer ankle"]')!;
  remove.focus();
  await click(remove);
  expect(document.activeElement).toBe(document.querySelector("[data-custom-area-toggle]"));
});
