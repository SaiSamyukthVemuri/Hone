// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: nav.refresh }),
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
const panel = vi.hoisted(() => ({ reportsDraft: false, entry: null as null | { profileId: string; mode: string } }));
vi.mock("@/components/machines/machine-first-setup-connected", async () => {
  const { useReportDraft } = await import("@/components/machines/draft-registry");
  const { MachineReadingEntry } = await import("@/components/machines/machine-reading-entry");
  const { profileById } = await import("@/lib/machines/catalogue");
  const { createElement } = await import("react");
  return {
    MachineFirstSetupConnected: () => {
      useReportDraft({ draft: panel.reportsDraft, unresolved: false });
      if (!panel.entry) return createElement("div", { "data-testid": "stand-in-panel" });
      const profile = profileById(panel.entry.profileId)!;
      const mode = profile.modes.find((m) => m.key === panel.entry!.mode)!;
      return createElement(MachineReadingEntry, { profile, mode, blockId: "b1", deviceId: "d1", recordedGroups: [], onRecord: async () => ({ ok: true, captures: 1 }) });
    },
  };
});
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider, VisitSaveControl } = await import("@/components/charting-visit-save");
const { ChartingViewContext } = await import("@/components/charting-view-context");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const BLOCK = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null, minutes_performed: null,
  machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const cancelled = vi.fn();
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  cancelled.mockReset();
  blockActions.updateTreatmentAreaWithEntryAction.mockReset();
  blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { ...BLOCK, updated_at: "2026-11-06T10:05:00.000Z" } });
});
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; panel.reportsDraft = false; panel.entry = null; });
async function mount(view: "new" | "current" = "current") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(ChartingViewContext.Provider, { value: { view, setView: () => undefined, notice: null } }, createElement(ChartingVisitDraftProvider, null,
        createElement(ChartingVisitSaveProvider, null,
          createElement(BlockSetupForm, { sessionId: "s1", clientId: "c1", previousBlock: null, block: BLOCK as never, firstEntry: null, initialAreas: [{ area: "Upper lip", side: "center" }] as never, onCancel: cancelled }),
          createElement(VisitSaveControl)))),
    ),
  );
}
async function typeNote() {
  const ta = host!.querySelector<HTMLTextAreaElement>('[data-testid="additional-notes"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => { setter.call(ta, "an edited note"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
}
const saveVisit = () => act(async () => void host!.querySelector<HTMLButtonElement>('[data-testid="visit-save-button"]')!.click());
const status = () => host!.querySelector('[data-testid^="visit-save-result-"]')?.getAttribute("data-status");
describe("Save visit on an existing area", () => {
  it("CONTROL: an edited note and no machine draft is saved", async () => {
    await mount();
    await typeNote();
    await saveVisit();
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(status()).toBe("saved");
  });
  it("UNSAVED NATIVE READINGS: the area is HELD, the save action is never called, and the result says so", async () => {
    panel.reportsDraft = true;
    await mount();
    await typeNote();
    await saveVisit();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(status()).toBe("held");
    expect(host!.querySelector('[data-testid^="visit-save-result-"]')!.textContent).toContain("See the message on that section");
    expect(host!.textContent, "the message the result line points to is on the section").toContain("This area has typed machine settings");
  });
  it("held even when the area itself has nothing else to save (the readings are the unsaved thing)", async () => {
    panel.reportsDraft = true;
    await mount();
    await saveVisit();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(status()).toBe("held");
  });
  for (const [name, profileId, pick, view] of [["MultiPlex", "xcell", "multiplex", "new"], ["MultiPlex", "xcell", "multiplex", "current"], ["Senior 3G", "dectro-apilus:senior-3g", null, "new"]] as const) {
    it(`${name}, ${view}: no way of saving closes the form over a typed reading, and discarding it frees the way`, async () => {
      const { XCELL_PUR_PROFILE_ID } = await import("@/lib/machines/xcell-pur");
      const { profileById } = await import("@/lib/machines/catalogue");
      const id = profileId === "xcell" ? XCELL_PUR_PROFILE_ID : profileId;
      panel.entry = { profileId: id, mode: pick ?? profileById(id)!.modes[0]!.key };
      await mount(view);
      await typeNote();
      const reading = () => host!.querySelector<HTMLInputElement>('input[data-testid^="reading-"]')!;
      const write = (value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reading(), value); reading().dispatchEvent(new Event("input", { bubbles: true })); });
      const press = (id: string) => act(async () => void host!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
      const shown = vi.fn();
      Element.prototype.scrollIntoView = shown;
      expect(host!.querySelector('[data-testid="machine-reading-discard"]')).toBeNull();
      expect(host!.querySelector('[data-testid="save-and-add-another"]'), "a saved area has no Save & add another").toBeNull();
      await write("2.1");
      await press("save-treatment-area");
      expect(shown.mock.contexts[0]).toBe(host!.querySelector('[data-testid="machine-reading-save"]'));
      if (view === "new") {
        await press("cancel-treatment-area");
        expect(cancelled, "Cancel asks first").not.toHaveBeenCalled();
        await act(async () => void document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-cancel"]')!.click());
      }
      await saveVisit();
      expect(status()).toBe("held");
      expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
      expect(host!.querySelector('[role="alert"]')!.textContent).toBe("This area has typed machine settings that are not saved. Press Save these settings, or clear the fields, then save the block.");
      expect(reading().value).toBe("2.1");
      await press("machine-reading-discard");
      expect(reading().value).toBe("");
      expect(host!.textContent).not.toContain("This area has typed machine settings");
      await write("2");
      expect(host!.textContent, "no red words before a press").not.toContain("This area has typed machine settings");
      await write("");
      await press("save-treatment-area");
      expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    });
  }
  it("OUT-OF-RANGE VALUE through Save visit: the form's own checks refuse it, the action is never called", async () => {
    await mount();
    const thermo = [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Thermolysis") as HTMLButtonElement;
    await act(async () => void thermo.click());
    const intensity = host!.querySelector<HTMLInputElement>('input[type="number"][max="100"]')!;
    expect(intensity, "the intensity input (max 100) must exist").not.toBeNull();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(intensity, "101"); intensity.dispatchEvent(new Event("input", { bubbles: true })); });
    await saveVisit();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(status()).toBe("failed");
  });
});
