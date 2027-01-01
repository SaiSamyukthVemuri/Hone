// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartRailProvider } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { currentProfile } from "@/lib/machines/profile-contract";
import { NO_PERSISTENCE } from "@/lib/machines/selection-store";
import type { SessionBlockWithEntries } from "@/lib/supabase/queries";
import { saved } from "../components/charting-v11-batch-e.fixture";

const actions = vi.hoisted(() => ({ loadMachines: vi.fn(), createArea: vi.fn(), remember: vi.fn(), clear: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  loadMachineSetupContext: actions.loadMachines,
  rememberMachineSelectionAction: actions.remember,
  clearMachineSelectionAction: actions.clear,
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => ({
  ...await orig<Record<string, unknown>>(), createTreatmentAreaWithEntryAction: actions.createArea,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();
const profile = currentProfile(MACHINE_CATALOGUE, "dectro-apilus:junior-3g")!;
const sourceDevice = { deviceId: "source-machine", studioId: "studio", profileId: profile.profileId, profileVersion: profile.version, displayName: "Treatment room Junior", installedOptions: [], retiredAt: null };
const otherDevice = { ...sourceDevice, deviceId: "other-machine", displayName: "Spare Junior" };
const context: MachineSetupContext = {
  scope: { studioId: "studio", practitionerId: "owner" },
  devices: [sourceDevice, otherDevice], inventoryReason: null, rolloutNotice: null,
  remembered: { deviceId: otherDevice.deviceId, modeKey: "flash" }, rememberedUnavailable: null,
  persistence: NO_PERSISTENCE, catalogue: [...MACHINE_CATALOGUE], canManageMachines: true,
  priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false,
  unitNames: {}, suggestedMachine: null, clientLastMachine: null, restoredSelection: null,
  legacyMachine: { profileId: LEGACY_MACHINE_PROFILE_ID, label: "Apilus xCell Pur" }, multiplexRoute: null,
  defaultMachine: null, manualMachineOnly: false,
};
const legacyBlock = saved as unknown as SessionBlockWithEntries;
const nativeBlock: SessionBlockWithEntries = { ...legacyBlock, studio_machine_id: sourceDevice.deviceId, machine_profile_id: sourceDevice.profileId, machine_mode_key: "thermolysis", mode: null, energy_level: null };
const readings: RecordedReading[] = [
  { key: "hf_pulse_time", value: 0.3, unit: "s", decimals: 1 },
  { key: "hf_intensity", value: 42, unit: "%", decimals: 0 },
  { key: "pulse_count", value: 1, unit: "count", decimals: 0 },
].map(({ key, value, unit, decimals }) => ({
  blockId: nativeBlock.id, captureId: "latest-capture", revision: 2, deviceId: sourceDevice.deviceId,
  profileId: profile.profileId, profileVersion: profile.version, modeKey: "thermolysis", groupKey: "g3",
  channels: [], stageKey: null, fieldKey: key, nativeUnit: unit, decimals,
  value: { kind: "value", value }, observationSource: "practitioner-entered", recordedAt: "2026-12-13T10:00:00Z",
}));

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const element = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)!;
const press = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
};
const chooseMachine = async (id: string) => {
  const select = element<HTMLSelectElement>("machine-select");
  await act(async () => {
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const save = async () => {
  await press("Upper lip");
  await act(async () => element<HTMLButtonElement>("save-treatment-area").click());
};

beforeEach(() => {
  vi.clearAllMocks();
  actions.loadMachines.mockResolvedValue(context);
  actions.createArea.mockResolvedValue({ ok: true });
  actions.remember.mockResolvedValue({ ok: true });
  actions.clear.mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function openReuse(block: SessionBlockWithEntries, sourceReadings: RecordedReading[]) {
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
    h(ChartRailProvider, null,
      h(SessionBlocksView, {
        sessionId: "s1", clientId: "c1", blocks: [block], orphanEntries: [],
        nativeReadings: { [block.id]: { readings: sourceReadings, unavailable: false } },
        nativeUnitNames: { [sourceDevice.deviceId]: sourceDevice.displayName },
      }),
    ),
  )));
  await press("Reuse settings");
}

async function reuseFrom(block: SessionBlockWithEntries, sourceReadings: RecordedReading[] = []) {
  await openReuse(block, sourceReadings);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="reuse-choice"]')!.click());
  expect(host.textContent).toContain("Settings copied from");
}

describe("Focus reuse retains the source setup", () => {
  it("keeps a machine-free source machine-free even when another device is remembered", async () => {
    await reuseFrom(legacyBlock);
    expect(element("new-view-hint-machine")).toBeNull();
    await press("Choose machine");
    expect(element<HTMLSelectElement>("machine-select").value).toBe("");
    await save();
    expect(actions.createArea).toHaveBeenCalledWith(expect.objectContaining({ machineIdentity: null, energyLevel: 8 }));
  });

  it("selects the exact legacy profile and carries its settings without visit observations", async () => {
    await reuseFrom({ ...legacyBlock, machine_profile_id: LEGACY_MACHINE_PROFILE_ID });
    expect(element("new-view-hint-machine")).not.toBeNull();
    expect(element<HTMLSelectElement>("machine-select").value).toBe("legacy:xcell");
    expect(element<HTMLSelectElement>("machine-select").disabled).toBe(false);
    expect(element<HTMLTextAreaElement>("additional-notes").value).toBe("");
    await save();
    expect(actions.createArea).toHaveBeenCalledWith(expect.objectContaining({
      areas: [expect.objectContaining({ area: "Upper lip" })], minutesPerformed: null, toleranceRating: null, reactionNotes: null,
      mode: "blend", energyLevel: 8, machineIdentity: { machineId: null, modeKey: null, profileId: LEGACY_MACHINE_PROFILE_ID },
    }));
  });

  it("does not copy readings if the block is missing its machine profile", async () => {
    await openReuse({ ...nativeBlock, machine_profile_id: null }, readings);
    const choice = document.querySelector<HTMLButtonElement>('[data-testid="reuse-choice"]')!;
    expect(choice.disabled).toBe(true);
    expect(choice.textContent).toContain("The readings do not match this machine or mode.");
    expect(choice.textContent).not.toContain("Reload");
    expect(actions.createArea).not.toHaveBeenCalled();
  });

  it("sends editable current native settings as fresh captures on the exact device and mode", async () => {
    const prior: RecordedReading = { ...readings[1], captureId: "prior-capture", revision: 1, value: { kind: "value", value: 21 } };
    const unrelated: RecordedReading = { ...readings[1], captureId: "other-machine-capture", deviceId: otherDevice.deviceId, revision: 4, value: { kind: "value", value: 99 } };
    await reuseFrom(nativeBlock, [prior, unrelated, ...readings]);
    expect(element("new-view-hint-machine")).not.toBeNull();
    expect(element<HTMLSelectElement>("machine-select").value).toBe(sourceDevice.deviceId);
    expect(element<HTMLSelectElement>("machine-select").disabled).toBe(false);
    expect(element("machine-mode-thermolysis").getAttribute("aria-pressed")).toBe("true");
    const intensity = element<HTMLInputElement>("reading-hf_intensity");
    expect(intensity.value).toBe("42");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(intensity, "45"); intensity.dispatchEvent(new Event("input", { bubbles: true })); });
    await save();
    expect(actions.remember).not.toHaveBeenCalled();
    expect(actions.createArea).toHaveBeenCalledWith(expect.objectContaining({
      mode: null, energyLevel: null, minutesPerformed: null, toleranceRating: null,
      machineIdentity: { machineId: sourceDevice.deviceId, modeKey: "thermolysis", profileId: null },
      initialSetup: expect.objectContaining({ machineId: sourceDevice.deviceId, modeKey: "thermolysis", groups: [expect.objectContaining({
        groupKey: null, newGroupRef: "g1", channels: [], readings: expect.arrayContaining([
          expect.objectContaining({ fieldKey: "hf_intensity", value: { kind: "value", value: 45 } }),
          expect.objectContaining({ fieldKey: "hf_pulse_time", value: { kind: "value", value: 0.3 } }),
        ]),
      })] }),
    }));
  });

  it("keeps the available source device but requires a choice for a missing legacy mode", async () => {
    await reuseFrom({ ...nativeBlock, machine_mode_key: null });
    expect(element<HTMLSelectElement>("machine-select").value).toBe(sourceDevice.deviceId);
    expect(element("machine-mode-unresolved").textContent).toContain("The source mode is unavailable or missing");
    expect(element<HTMLButtonElement>("save-treatment-area").disabled).toBe(true);
    await press("Thermolysis");
    await save();
    expect(actions.createArea).toHaveBeenCalledWith(expect.objectContaining({
      machineIdentity: expect.objectContaining({ machineId: sourceDevice.deviceId, modeKey: "thermolysis" }), initialSetup: null,
    }));
  });

  it("leaves a retired source unselected and does not transfer its values to a replacement", async () => {
    actions.loadMachines.mockResolvedValue({ ...context, devices: [{ ...sourceDevice, retiredAt: "2026-12-13T09:00:00Z" }, otherDevice] });
    await reuseFrom(nativeBlock, readings);
    expect(element("reused-machine-unavailable").textContent).toContain(sourceDevice.displayName);
    expect(element<HTMLSelectElement>("machine-select").value).toBe("");
    expect(element("new-view-hint-machine")).toBeNull();
    expect(element<HTMLButtonElement>("save-treatment-area").disabled).toBe(true);
    await chooseMachine(otherDevice.deviceId);
    expect(element<HTMLInputElement>("reading-hf_intensity").value).toBe("");
    await save();
    expect(actions.createArea).toHaveBeenCalledWith(expect.objectContaining({
      machineIdentity: expect.objectContaining({ machineId: otherDevice.deviceId }), initialSetup: null,
    }));
  });
});
