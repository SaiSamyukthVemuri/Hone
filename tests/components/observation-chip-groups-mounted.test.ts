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

describe("finding rows in the pass editor", () => {
  it.each(["new", "current"] as const)("uses the same grouped values in %s", async view => {
    await mount(view);
    expect(group("Redness")?.contains(chip("Mild redness"))).toBe(true);
    expect(group("Swelling")?.contains(chip("Intense swelling"))).toBe(true);
    expect(group("Sensitivity")?.contains(chip("Sensitive skin"))).toBe(true);
    expect(group("Hair")?.contains(chip("Coarse hair"))).toBe(true);
    expect(group("Stage")?.contains(chip("Anagen"))).toBe(true);
    expect(chip("Coarse hair").textContent).toBe(view === "new" ? "Coarse" : "+ Coarse hair");
    expect(chip("Lots of anagen").closest("details")).not.toBeNull();
    expect(chip("Client tolerated well")).toBeTruthy();
  });

  it("uses a separate row for every category in the new view", async () => {
    await mount();
    for (const [label, choices] of Object.entries({
      Redness: ["Mild", "Moderate", "Intense"],
      Swelling: ["Mild", "Moderate", "Intense"],
      Hair: ["Fine", "Medium", "Coarse"],
      Density: ["Light", "Medium", "Dense"],
      "Hair type": ["Vellus", "Accelerated vellus", "Terminal"],
      Follicle: ["Shallow", "Deep", "Curved", "Well-hydrated", "Dehydrated"],
      Stage: ["Anagen", "Catagen", "Telogen"],
      Skin: ["PIE", "PIH", "Acne", "Rosacea"],
      Clearance: ["Partial", "Almost full", "Full"],
    })) {
      expect([...group(label)!.querySelectorAll("button")].map(b => b.textContent)).toEqual(choices);
    }
    await act(async () => chip("Mild redness").click());
    await act(async () => chip("Moderate redness").click());
    expect(chip("Mild redness").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Moderate redness").getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps independent selections in one row", async () => {
    await mount();
    for (const c of ["Deep follicles", "Curved follicles", "Deep follicles"]) {
      await act(async () => chip(c).click());
    }
    expect(chip("Deep follicles").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Curved follicles").getAttribute("aria-pressed")).toBe("true");
  });
});
