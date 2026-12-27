// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement as h, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
import { DoneChartingButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/DoneChartingButton";
import { ChartingVisitSaveProvider, VisitSaveControl, useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CSS = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.head.innerHTML = document.body.innerHTML = "";
  vi.unstubAllGlobals();
  push.mockReset();
});
async function mount(el: React.ReactElement) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(el));
}

describe("a chosen charting chip", () => {
  function chip(classes: string, pressed: boolean) {
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = CSS.replace(/:global\(([^()]*)\)/g, "$1");
    document.body.innerHTML = `<div class="editor"><button aria-pressed="${pressed}" class="${classes}">Chin</button></div>`;
    return getComputedStyle(document.querySelector("button")!);
  }
  it.each([["px-2.5", 1.25], ["px-3", 1.5], ["px-4", 2]])("%s carries a tick without growing, so its neighbours stay put", (pad, both) => {
    const style = chip(`bg-neutral-900 ${pad}`, true);
    expect(style.background + style.backgroundImage).toContain("data:image/svg+xml");
    const [left, right] = style.getPropertyValue("padding-inline").split(" ").map(parseFloat);
    expect(left + right).toBeCloseTo(both);
  });
  it("shows no tick on a chip that is not chosen", () => {
    const style = chip("bg-white px-3", false);
    expect(style.background + style.backgroundImage).not.toContain("svg");
  });
  it("uses only the shared durations", () => {
    expect(CSS).not.toMatch(/\b\d+m?s\b(?!\))/);
  });
});

describe("the save result after Save visit", () => {
  function Section({ id, outcome }: { id: string; outcome: SaveOutcome }) {
    const ref = useRef<HTMLDivElement>(null);
    useRegisterVisitSaver(id, id, ref, async () => outcome);
    return h("div", { ref });
  }
  it("ticks only a section the server confirmed, and keeps the words for every result", async () => {
    const outcomes: SaveOutcome[] = [{ status: "saved" }, { status: "nothing" }, { status: "held", message: "x" }, { status: "failed", message: "x" }, { status: "unknown" }];
    await mount(h(ChartingVisitSaveProvider, null, ...outcomes.map((o) => h(Section, { key: o.status, id: o.status, outcome: o })), h(VisitSaveControl)));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="visit-save-button"]')!.click());
    const line = (s: string) => document.querySelector(`[data-testid="visit-save-result-${s}"]`)!;
    expect(line("saved").textContent).toBe("saved: Saved");
    expect(line("saved").querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    for (const s of ["nothing", "held", "failed", "unknown"]) expect(line(s).querySelector("svg"), s).toBeNull();
    expect(line("held").textContent).toBe("held: Not saved. See the message on that section.");
  });
});

describe("the aftercare question before finishing", () => {
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!;
  const open = async () => {
    await mount(h(DoneChartingButton, { sessionId: "s", doneHref: "/done", aftercareExplained: false, markAction: async () => ({ ok: true }) }));
    await act(async () => button("Done charting").click());
  };
  it("moves on at once: the way out never waits for the dialog to finish closing", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await open();
    await act(async () => button("Continue without marking").click());
    expect(push).toHaveBeenCalledWith("/done");
  });
  it("closes on Escape, is out of reach while it fades, and hands focus back", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await open();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[data-presence="closing"]')!.hasAttribute("inert")).toBe(true);
    await act(async () => void (await new Promise((r) => setTimeout(r, 260))));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Done charting"));
  });
});
