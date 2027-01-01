// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ loadMachineSetupContext: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ addElectrolysisEntryAction: vi.fn() }));
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { SimplifiedEntryForm } from "@/app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form";
import { ChartingVisitDraftProvider } from "@/components/charting-visit-draft";
import { ChartingViewContext } from "@/components/charting-view-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const BLOCK = { id: "b1", mode: null, apilus_modality: null, energy_level: null, minutes_performed: null, probe_type: null, probe_size: null, machine_frequency: null };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});

async function mount(view: "new" | "current" = "new") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(
        ChartingViewContext.Provider,
        { value: { view, setView: () => undefined, notice: null } },
        createElement(ChartingVisitDraftProvider, null, createElement(SimplifiedEntryForm, { block: BLOCK as never, sessionId: "s1", clientId: "c1" })),
      ),
    ),
  );
}
const group = (name: string) => [...host!.querySelectorAll<HTMLElement>('[role="group"]')].find((el) => el.getAttribute("aria-label") === name) ?? null;
const chip = (label: string) => host!.querySelector<HTMLButtonElement>(`[data-testid="obs-chip-${label}"]`)!;

describe("the pass form shows redness, swelling and sensitivity as groups of independent choices", () => {
  it("each group holds its chips", async () => {
    await mount();
    expect(group("Redness")?.contains(chip("Mild redness"))).toBe(true);
    expect(group("Redness")?.contains(chip("Redness (erythema)"))).toBe(true);
    expect(group("Swelling")?.contains(chip("Swelling"))).toBe(true);
    expect(group("Sensitivity")?.contains(chip("Sensitive skin"))).toBe(true);
    expect(group("Hair & follicle")?.contains(chip("Coarse hair"))).toBe(true);
    expect(group("Growth")?.contains(chip("Lots of anagen"))).toBe(true);
    expect(group("Other")?.contains(chip("Client tolerated well"))).toBe(true);
    expect(chip("Coarse hair").textContent).toBe("Coarse hair");
  });

  it("the Classic view keeps its four groups and the plus on an open choice", async () => {
    await mount("current");
    expect(group("Other observations")?.contains(chip("Coarse hair"))).toBe(true);
    expect(group("Hair & follicle")).toBeNull();
    expect(chip("Coarse hair").textContent).toBe("+ Coarse hair");
  });

  it("two chips in one group are selected independently, and unselecting one leaves the other", async () => {
    await mount();
    await act(async () => chip("Mild redness").click());
    await act(async () => chip("Redness (erythema)").click());
    expect(chip("Mild redness").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Redness (erythema)").getAttribute("aria-pressed")).toBe("true");
    await act(async () => chip("Mild redness").click());
    expect(chip("Mild redness").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Redness (erythema)").getAttribute("aria-pressed")).toBe("true");
  });
});
