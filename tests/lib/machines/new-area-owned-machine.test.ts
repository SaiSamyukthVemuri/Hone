import { describe, expect, it } from "vitest";
import { applyEnabledMachines } from "@/lib/machines/enabled-machines";
import { preselectOnlyChoice } from "@/lib/machines/preselect";
import type { StudioDevice } from "@/lib/machines/selection";
import type { StudioMachineSettings } from "@/lib/machines/studio-machine-settings";

const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const dev = (deviceId: string, profileId: string, over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId, studioId: "s", profileId, profileVersion: 3, displayName: deviceId, installedOptions: [], retiredAt: null, ...over,
});
const senior = dev("sen-1", SEN);
const junior = dev("jun-1", JUN);
const pur = dev("pur-1", PUR);
const XCELL = { kind: "legacy" };
const unit = (deviceId: string) => ({ kind: "native", deviceId });

// What the seed stores for every studio: xCell on and default, whether or not anyone chose it.
const seeded = (...units: StudioMachineSettings["enabled"][number][]): StudioMachineSettings => ({ enabled: [PUR, ...units], defaultModel: PUR });
const apply = (over: Partial<Parameters<typeof applyEnabledMachines>[0]>) =>
  applyEnabledMachines({
    settings: seeded(), creating: true, devices: [], legacyOffered: true, xcell: "none", mostlyOnXcell: false, unreadable: false,
    remembered: null, suggestedMachine: null, clientLastMachine: null, isSelectable: () => true, ...over,
  });
const chosen = (over: Parameters<typeof apply>[0]) => apply(over).defaultMachine;

describe("the owner's rule: every xCell entry is an Apilus xCell Pur, and a studio starts on it unless it has only other machines", () => {
  const studios: Array<[string, Parameters<typeof apply>[0], unknown]> = [
    ["an xCell with a registered unit", { devices: [pur], xcell: "owned" }, XCELL],
    ["an xCell without a registered unit", { xcell: "used" }, XCELL],
    ["an xCell without a registered unit, beside a registered Senior", { settings: seeded(SEN), devices: [senior], xcell: "used" }, XCELL],
    ["a new studio with nothing charted", { xcell: "none" }, XCELL],
    ["a Senior only, with the stored xCell default nobody chose", { settings: seeded(SEN), devices: [senior] }, unit("sen-1")],
    ["a Junior only, with the stored xCell default nobody chose", { settings: seeded(JUN), devices: [junior] }, unit("jun-1")],
  ];
  it.each(studios)("%s", (_name, over, expected) => {
    expect(chosen(over)).toEqual(expected);
    expect(apply(over).manualOnly).toBe(false);
  });
  it("the same studios without machine switches: one machine starts, an xCell beside a Senior is the practitioner's choice as today", () => {
    expect(chosen({ settings: null, xcell: "used" })).toEqual(XCELL);
    expect(chosen({ settings: null, xcell: "none" })).toEqual(XCELL);
    expect(chosen({ settings: null, devices: [senior], xcell: "none" })).toEqual(unit("sen-1"));
    expect(chosen({ settings: null, devices: [senior], xcell: "used" })).toBeNull();
  });
  it("the browser never decides about the xCell by itself", () => {
    expect(preselectOnlyChoice([], true)).toBeNull();
  });
  it("two or more machines other than xCell and no valid default: the practitioner chooses", () => {
    expect(chosen({ settings: seeded(SEN, JUN), devices: [senior, junior] })).toBeNull();
    expect(chosen({ settings: seeded(SEN), devices: [senior, dev("sen-2", SEN)] })).toBeNull();
  });
  it("an owner's Senior or Junior default stays, with or without an xCell", () => {
    for (const xcell of ["owned", "used", "removed", "none", "unknown"] as const) {
      expect(chosen({ settings: { enabled: [PUR, SEN, JUN], defaultModel: SEN }, devices: [senior, junior], xcell }), xcell).toEqual(unit("sen-1"));
      expect(chosen({ settings: { enabled: [PUR, SEN, JUN], defaultModel: JUN }, devices: [senior, junior], xcell }), xcell).toEqual(unit("jun-1"));
    }
  });
  it("a Senior the owner switched off does not stand in the way of the xCell that is on", () => {
    expect(chosen({ settings: seeded(), devices: [senior] })).toEqual(XCELL);
  });
  it("a Senior the picker cannot use just now: nothing is chosen in its place", () => {
    expect(chosen({ settings: seeded(SEN), devices: [senior], isSelectable: () => false })).toBeNull();
  });
  it("a studio that retired its own Pur, or its only machine without ever charting on an xCell, does not start on an xCell", () => {
    expect(chosen({ xcell: "removed" })).toBeNull();
    expect(chosen({ settings: seeded(SEN), devices: [senior], xcell: "removed" })).toEqual(unit("sen-1"));
  });
  it("a failed read: the practitioner chooses", () => {
    expect(chosen({ xcell: "unknown" })).toBeNull();
    expect(chosen({ settings: seeded(SEN), devices: [senior], xcell: "unknown" })).toBeNull();
  });
  it("two units of the default model: the practitioner chooses which", () => {
    const settings: StudioMachineSettings = { enabled: [PUR, SEN, JUN], defaultModel: SEN };
    expect(chosen({ settings, devices: [senior, dev("sen-2", SEN)] })).toBeNull();
    expect(chosen({ settings, devices: [senior, dev("sen-2", SEN), junior] })).toBeNull();
    expect(chosen({ settings, devices: [senior, dev("sen-2", SEN, { retiredAt: "2026-12-01T00:00:00Z" }), junior] }), "only one is in service").toEqual(unit("sen-1"));
  });
  it("a valid default wins over the other eligible machines", () => {
    expect(chosen({ settings: { enabled: [PUR, SEN, JUN], defaultModel: SEN }, devices: [senior, junior, pur], xcell: "owned" })).toEqual(unit("sen-1"));
  });
  it("the seeded xCell default beside a registered Senior is a choice only in a studio that mostly charts on the xCell", () => {
    const both = { settings: seeded(SEN), devices: [senior, pur], xcell: "owned" as const };
    expect(chosen({ ...both, mostlyOnXcell: true })).toEqual(XCELL);
    expect(chosen({ ...both, mostlyOnXcell: false })).toBeNull();
  });
  it("a default whose unit is retired, missing, a placeholder or unselectable is not used", () => {
    const settings: StudioMachineSettings = { enabled: [PUR, SEN, JUN], defaultModel: SEN };
    const both = [dev("sen-1", SEN, { retiredAt: "2026-12-01T00:00:00Z" }), junior, dev("oth-1", "lumenis:lightsheer")];
    expect(chosen({ settings, devices: both })).toBeNull();
    expect(chosen({ settings, devices: [both[0]!, junior] }), "one eligible machine is left").toEqual(unit("jun-1"));
    expect(chosen({ settings, devices: [] })).toBeNull();
    expect(chosen({ settings, devices: [dev("sen-1", SEN, { isUnspecified: true })] })).toBeNull();
    expect(chosen({ settings, devices: [senior], isSelectable: () => false })).toBeNull();
  });
  it("a unit of a model that has no switch in Settings is offered, and counted, but not started on", () => {
    const noSwitch = dev("oth-1", "lumenis:lightsheer");
    expect(chosen({ devices: [noSwitch] })).toBeNull();
    expect(chosen({ settings: seeded(SEN), devices: [senior, noSwitch] })).toBeNull();
  });
  it("a default model that is switched off is not used", () => {
    expect(chosen({ settings: { enabled: [PUR, JUN], defaultModel: SEN }, devices: [senior, junior] })).toEqual(unit("jun-1"));
  });
  it("xCell the studio has but that cannot be offered just now does not make another machine the only one", () => {
    const r = apply({ settings: seeded(SEN), devices: [senior], legacyOffered: false, xcell: "owned" });
    expect(r.defaultMachine).toBeNull();
    expect(r.manualOnly).toBe(true);
  });
  it("xCell the studio has but that cannot be offered just now does not cancel a valid Senior default", () => {
    const settings: StudioMachineSettings = { enabled: [PUR, SEN, JUN], defaultModel: SEN };
    const r = apply({ settings, devices: [senior, junior], legacyOffered: false, xcell: "owned" });
    expect([r.defaultMachine, r.manualOnly]).toEqual([unit("sen-1"), false]);
  });
  it("a remembered or client-last machine that is now off is dropped, and the owned machine is used", () => {
    const r = apply({ settings: seeded(SEN), devices: [senior, junior], remembered: { deviceId: "jun-1" }, clientLastMachine: { deviceId: "jun-1" } });
    expect([r.remembered, r.clientLastMachine, r.defaultMachine]).toEqual([null, null, unit("sen-1")]);
  });
  it("a saved area reopened for editing keeps everything it had and takes no default", () => {
    const r = apply({ creating: false, unreadable: true, devices: [senior, junior], remembered: { deviceId: "jun-1" }, clientLastMachine: { deviceId: "jun-1" } });
    expect(r.devices).toEqual([senior, junior]);
    expect(r.legacyOffered).toBe(true);
    expect([r.remembered?.deviceId, r.clientLastMachine?.deviceId, r.defaultMachine, r.manualOnly]).toEqual(["jun-1", "jun-1", null, false]);
  });
  it("settings that could not be read: every machine stays listed and nothing is chosen", () => {
    const r = apply({ settings: null, unreadable: true, devices: [senior], remembered: { deviceId: "sen-1" }, clientLastMachine: { deviceId: "sen-1" }, xcell: "owned" });
    expect(r.devices).toEqual([senior]);
    expect([r.remembered, r.clientLastMachine, r.defaultMachine, r.manualOnly]).toEqual([null, null, null, true]);
  });
});
