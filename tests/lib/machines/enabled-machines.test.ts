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

  it("the default is the preselect: the xCell entry for Pur, the lowest-id selectable live unit for Senior", () => {
    expect(apply({ enabled: [PUR, SEN], defaultModel: PUR }).defaultMachine).toEqual({ kind: "legacy" });
    const two = [dev("sen-b", SEN), dev("sen-a", SEN), dev("sen-0", SEN, { retiredAt: "2026-11-01T00:00:00Z" })];
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: two }).defaultMachine).toEqual({ kind: "native", deviceId: "sen-a" });
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: two, isSelectable: (d) => d.deviceId === "sen-b" }).defaultMachine).toEqual({ kind: "native", deviceId: "sen-b" });
  });

  it("a default with nothing the picker can show preselects nothing (it never falls back to another model)", () => {
    expect(apply({ enabled: [PUR, SEN], defaultModel: SEN }, { devices: [pur] }).defaultMachine).toBeNull();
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

  it("no settings (rollout off, failed read): the picker is exactly what it was", () => {
    const r = apply(null, { remembered: { deviceId: "jun-1" } });
    expect(r.devices).toEqual(all);
    expect(r.remembered).toEqual({ deviceId: "jun-1" });
    expect(r.defaultMachine).toBeNull();
  });
});
