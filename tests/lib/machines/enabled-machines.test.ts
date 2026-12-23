import { describe, expect, it } from "vitest";
import { applyEnabledMachines } from "../../../lib/machines/enabled-machines";
import type { StudioDevice } from "../../../lib/machines/selection";
import type { StudioMachineSettings } from "../../../lib/machines/studio-machine-settings";
const S = "studio-1";
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const dev = (deviceId: string, profileId: string, over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId, studioId: S, profileId, profileVersion: 3, displayName: deviceId, installedOptions: [], retiredAt: null, ...over,
});
const senior = dev("sen-1", SEN);
const junior = dev("jun-1", JUN);
const pur = dev("pur-1", PUR, { profileVersion: 1 });
const other = dev("other-1", "lumenis:lightsheer");
const all = [senior, junior, pur, other];
const apply = (settings: StudioMachineSettings | null, over: Partial<Parameters<typeof applyEnabledMachines>[0]> = {}) =>
  applyEnabledMachines({
    settings,
    creating: true,
    devices: all,
    legacyOffered: true,
    xcell: "owned",
    mostlyOnXcell: true,
    unreadable: false,
    remembered: null,
    suggestedMachine: null,
    clientLastMachine: null,
    isSelectable: () => true,
    ...over,
  });
describe("the owner's switches on a NEW area's picker", () => {
  it("only enabled models are listed; a unit of a model with no switch is never touched", () => {
    const r = apply({ enabled: [PUR, SEN], defaultModel: PUR });
    expect(r.devices.map((d) => d.deviceId)).toEqual(["sen-1", "pur-1", "other-1"]);
    expect(r.legacyOffered).toBe(true);
  });
  it("XCell Pur off removes the existing xCell entry and its units", () => {
    const r = apply({ enabled: [SEN], defaultModel: SEN });
    expect(r.legacyOffered).toBe(false);
    expect(r.devices.map((d) => d.deviceId)).toEqual(["sen-1", "other-1"]);
  });
  it("the default is the preselect: the xCell entry for Pur, the one selectable live unit for Senior", () => {
    expect(apply({ enabled: [PUR, SEN], defaultModel: PUR }).defaultMachine).toEqual({ kind: "legacy" });
    const two = [dev("sen-b", SEN), dev("sen-a", SEN), dev("sen-0", SEN, { retiredAt: "2026-11-01T00:00:00Z" })];
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: two }).defaultMachine, "two in service: the practitioner chooses").toBeNull();
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: two, isSelectable: (d) => d.deviceId === "sen-b" }).defaultMachine).toEqual({ kind: "native", deviceId: "sen-b" });
  });
  it("the xCell default beside another machine that can be picked now starts only in a studio that mostly charts on the xCell", () => {
    const settings: StudioMachineSettings = { enabled: [PUR, SEN], defaultModel: PUR };
    const first = (over: Parameters<typeof apply>[1]) => apply(settings, { mostlyOnXcell: false, devices: [pur, senior], ...over });
    expect(first({ mostlyOnXcell: true }).defaultMachine).toEqual({ kind: "legacy" });
    expect(first({}).defaultMachine).toBeNull();
    expect(first({}).manualOnly).toBe(false);
    expect(first({ remembered: { deviceId: "sen-1" }, clientLastMachine: { deviceId: null } }), "saved machines stay").toMatchObject({ remembered: { deviceId: "sen-1" }, clientLastMachine: { deviceId: null } });
    for (const [why, devices] of [["alone", [pur]], ["switched off", [pur, junior]], ["taken out of service", [pur, dev("sen-1", SEN, { retiredAt: "2026-11-01T00:00:00Z" })]]] as const) {
      expect(first({ devices: [...devices] }).defaultMachine, why).toEqual({ kind: "legacy" });
    }
    expect(first({ isSelectable: (d) => d.deviceId !== "sen-1" }).defaultMachine, "cannot be charted on").toEqual({ kind: "legacy" });
  });
  it("a default with nothing the picker can show gives way to the only machine left, or to nothing", () => {
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: [pur] }).defaultMachine).toEqual({ kind: "legacy" });
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: [pur, other] }).defaultMachine).toBeNull();
    expect(apply({ enabled: [PUR, SEN], defaultModel: PUR }, { legacyOffered: false }).defaultMachine).toBeNull();
  });
  it("a remembered, suggested or client-last pointer at a switched-off unit is cleared; one at an enabled unit is kept", () => {
    const r = apply({ enabled: [PUR, SEN], defaultModel: PUR }, { remembered: { deviceId: "jun-1" }, suggestedMachine: { deviceId: "jun-1" }, clientLastMachine: { deviceId: "sen-1" } });
    expect(r.remembered).toBeNull();
    expect(r.suggestedMachine).toBeNull();
    expect(r.clientLastMachine).toEqual({ deviceId: "sen-1" });
  });
});
describe("where the switches do not apply, nothing changes", () => {
  it("an EXISTING area keeps every machine (a saved Senior treatment reopens after Senior is switched off)", () => {
    const r = apply({ enabled: [PUR], defaultModel: PUR }, { creating: false, remembered: { deviceId: "sen-1" } });
    expect(r.devices).toEqual(all);
    expect(r.legacyOffered).toBe(true);
    expect(r.remembered).toEqual({ deviceId: "sen-1" });
    expect(r.defaultMachine).toBeNull();
  });
  it("no settings (rollout off): the picker is exactly what it was", () => {
    const r = apply(null, { remembered: { deviceId: "jun-1" } });
    expect(r.devices).toEqual(all);
    expect(r.remembered).toEqual({ deviceId: "jun-1" });
    expect(r.defaultMachine).toBeNull();
  });
});
describe("Sam's two picker and history rules (7 Dec)", async () => {
  const { singleMachineText, disabledInSettings } = await import("../../../lib/machines/enabled-machines");
  const one = [{ value: "pur-legacy", label: "Apilus XCell Pur" }];
  const two = [...one, { value: "sen-1", label: "Apilus Senior 3G" }];
  it("a NEW area with exactly one machine on shows that machine as plain text, not a dropdown", () => {
    expect(singleMachineText({ switchesOn: true, creating: true, options: one, value: "pur-legacy" })).toBe("Apilus XCell Pur");
  });
  it("two or more machines, a saved area, switches off, or nothing chosen yet keep the dropdown", () => {
    expect(singleMachineText({ switchesOn: true, creating: true, options: two, value: "sen-1" })).toBeNull();
    expect(singleMachineText({ switchesOn: true, creating: false, options: one, value: "pur-legacy" })).toBeNull();
    expect(singleMachineText({ switchesOn: false, creating: true, options: one, value: "pur-legacy" })).toBeNull();
    expect(singleMachineText({ switchesOn: true, creating: true, options: one, value: "" })).toBeNull();
  });
  it("a past treatment on a model that is now switched off is marked 'Disabled in Settings'; one on a model that is on, or outside the switches, is not", () => {
    const settings: StudioMachineSettings = { enabled: [PUR], defaultModel: PUR };
    expect(disabledInSettings({ machine_profile_id: SEN }, settings)).toBe(true);
    expect(disabledInSettings({ machine_profile_id: PUR }, settings)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: "lumenis:lightsheer" }, settings)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: null }, settings)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: SEN }, null), "no switches for this studio: nothing is marked").toBe(false);
  });
  it("a legacy xCell treatment counts as the Pur switch, as new treatments already do", () => {
    const purOff: StudioMachineSettings = { enabled: [SEN], defaultModel: SEN };
    const purOn: StudioMachineSettings = { enabled: [PUR], defaultModel: PUR };
    expect(disabledInSettings({ machine_profile_id: "dectro-apilus:xcell" }, purOff)).toBe(true);
    expect(disabledInSettings({ machine_profile_id: "dectro-apilus:xcell" }, purOn)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: null, apilus_modality: "Microflash", studio_machine_id: null }, purOff), "an older xCell area with no profile").toBe(true);
    expect(disabledInSettings({ machine_profile_id: null, apilus_modality: "Microflash", studio_machine_id: null }, purOn)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: null, mode: "galv", apilus_modality: null, studio_machine_id: null }, purOff), "an older galvanic xCell area stores no modality").toBe(true);
    expect(disabledInSettings({ machine_profile_id: null, mode: "galv", apilus_modality: null, studio_machine_id: null }, purOn)).toBe(false);
    expect(disabledInSettings({ machine_profile_id: null, mode: null, apilus_modality: null, studio_machine_id: null }, purOff), "no profile, no mode, no modality: not an xCell area").toBe(false);
  });
});
describe("the picker's no-machine hint (Sam, 8 Dec)", async () => {
  const { machinePickerHint } = await import("../../../lib/machines/enabled-machines");
  it("is hidden whenever the picker shows a single machine as plain text", () => {
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 0, chosen: false, singleText: "Dectro xCell", inventoryReason: null })).toBeUndefined();
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 0, chosen: false, singleText: "Dectro xCell", inventoryReason: "Some reason." })).toBeUndefined();
  });
  it("still shows, with its reason when there is one, when there is a dropdown and nothing selectable or chosen", () => {
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 0, chosen: false, singleText: null, inventoryReason: null })).toBe("No verified machine is available for this studio yet.");
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 0, chosen: false, singleText: null, inventoryReason: "Some reason." })).toBe("Some reason.");
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 1, chosen: false, singleText: null, inventoryReason: null })).toBeUndefined();
    expect(machinePickerHint({ legacyOffered: false, selectableCount: 0, chosen: true, singleText: null, inventoryReason: null })).toBeUndefined();
  });
  it("the panel takes its hint from this helper", async () => {
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync("components/machines/machine-first-setup-panel.tsx", "utf8");
    expect(panel).toContain("hint={machinePickerHint({ selectableCount: selectable.length, chosen: chosen !== null, singleText, inventoryReason, legacyOffered: legacyMachine !== null })}");
  });
});
