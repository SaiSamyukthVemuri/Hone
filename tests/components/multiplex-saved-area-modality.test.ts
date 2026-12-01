// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// HON-8 (Chloe, iPad). On a SAVED area (one that already exists, with or without legacy readings), the Modality choice offered "MultiPlex" but only ever
// wrote the label: the structured xCell Pur readings never appeared, because the native machine is bound to a NEW area only (block-setup-form.tsx,
// `multiplexOffered`). The option must therefore not be offered there, and the area says why. A NEW area keeps it, and an area already saved with the
// MultiPlex label keeps showing it, so a recorded value is never hidden.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const blockActions = vi.hoisted(() => ({ updateTreatmentAreaWithEntryAction: vi.fn(), createTreatmentAreaWithEntryAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => blockActions);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/components/machines/machine-first-setup-connected", async () => {
  const { createElement } = await import("react");
  return { MachineFirstSetupConnected: () => createElement("div", { "data-testid": "stand-in-panel" }) };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider } = await import("@/components/charting-visit-save");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
const { MULTIPLEX_NEEDS_NEW_AREA, modalityChoices } = await import("@/lib/machines/modality-options");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: "Picoflash", energy_level: null, minutes_performed: null,
  machine_frequency: null, primary_area: "Chin", side: "left", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const READINGS = { thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 2 };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });

async function mount(block: Record<string, unknown> | null, firstEntry: Record<string, unknown> | null = null) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(ChartingVisitDraftProvider, null,
        createElement(ChartingVisitSaveProvider, null,
          createElement(BlockSetupForm, {
            sessionId: "s1", clientId: "c1", previousBlock: null, block: block as never, firstEntry: firstEntry as never,
            initialAreas: [{ area: "Chin", side: "left" }] as never, defaultMachineFrequency: null, onCancel: () => undefined,
            multiplexOffer: { deviceId: "unit-pur" },
          } as never)),
      ),
    ),
  );
}
const optionValues = () => Array.from(host!.querySelectorAll<HTMLOptionElement>('[data-testid="modality-select"] option')).map((o) => o.value);
const notice = () => host!.querySelector('[data-testid="multiplex-needs-new-area"]')?.textContent ?? null;

describe("MultiPlex in the Modality choice: saved area versus new area", () => {
  it("a saved area holding legacy readings does NOT offer MultiPlex, and says a new area is needed", async () => {
    await mount(BASE, READINGS);
    expect(optionValues()).toContain("Picoflash");
    expect(optionValues(), "no label-only MultiPlex on a saved area").not.toContain("Multiplex");
    expect(notice()).toBe(MULTIPLEX_NEEDS_NEW_AREA);
    expect(MULTIPLEX_NEEDS_NEW_AREA).toBe("To chart MultiPlex, add a new area with + Add settings block. The readings here are kept.");
  });

  it("a saved area with no readings yet still does not offer it (the native machine binds to a new area only)", async () => {
    await mount({ ...BASE, apilus_modality: null }, null);
    expect(optionValues()).not.toContain("Multiplex");
  });

  it("an area already saved with the MultiPlex label keeps showing it (a recorded value is never hidden) and shows no notice", async () => {
    await mount({ ...BASE, apilus_modality: "Multiplex" }, READINGS);
    expect(optionValues()).toContain("Multiplex");
    expect(notice()).toBeNull();
  });

  it("a NEW area still offers MultiPlex under Thermolysis, and shows no notice", async () => {
    await mount(null, null);
    const thermo = Array.from(host!.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Thermolysis")!;
    await act(async () => { thermo.click(); });
    expect(optionValues()).toContain("Multiplex");
    expect(notice()).toBeNull();
  });
});

describe("modalityChoices (pure)", () => {
  const all = ["Picoflash", "Meloflash", "Multiplex", "Synchro"];
  it("keeps MultiPlex when offered, selected, or already the stored value; drops it otherwise", () => {
    expect(modalityChoices({ options: all, multiplexOffered: true, multiplexSelected: false, existingArea: false, current: "" })).toEqual(all);
    expect(modalityChoices({ options: all, multiplexOffered: false, multiplexSelected: true, existingArea: true, current: "" })).toEqual(all);
    expect(modalityChoices({ options: all, multiplexOffered: false, multiplexSelected: false, existingArea: true, current: "Multiplex" })).toEqual(all);
    expect(modalityChoices({ options: all, multiplexOffered: false, multiplexSelected: false, existingArea: true, current: "Picoflash" })).toEqual(["Picoflash", "Meloflash", "Synchro"]);
  });
  it("leaves a NEW area's list alone even when the route is missing (that case is not this change)", () => {
    expect(modalityChoices({ options: all, multiplexOffered: false, multiplexSelected: false, existingArea: false, current: "" })).toEqual(all);
  });
});
