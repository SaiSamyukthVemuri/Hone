import { describe, expect, it } from "vitest";
import { isLegacyArea, isNativeMachineBlock } from "@/lib/machines/legacy-machine";
describe("isLegacyArea", () => {
  it.each([
    ["no machine", { machine_profile_id: null, studio_machine_id: null }, true],
    ["the legacy xCell name without a unit", { machine_profile_id: "dectro-apilus:xcell", studio_machine_id: null }, true],
    ["the legacy xCell name with a unit", { machine_profile_id: "dectro-apilus:xcell", studio_machine_id: "u1" }, false],
    ["a native profile with a unit", { machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "u1" }, false],
    ["a native profile without a unit", { machine_profile_id: "dectro-apilus:senior-3g", studio_machine_id: null }, false],
  ])("%s", (_name, area, legacy) => {
    expect(isLegacyArea(area)).toBe(legacy);
  });
});
describe("isNativeMachineBlock", () => {
  it("is false with no machine, and for the existing xCell workflow", () => {
    expect(isNativeMachineBlock(null)).toBe(false);
    expect(isNativeMachineBlock(undefined)).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: null })).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: "" })).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell" })).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell", machine_mode_key: null, studio_machine_id: null })).toBe(false);
  });
  it("is false for the legacy xCell id even when it carries a mode or a unit", () => {
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell", machine_mode_key: "multiplex" })).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell", studio_machine_id: "u1" })).toBe(false);
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell", machine_mode_key: "multiplex", studio_machine_id: "u1" })).toBe(false);
  });
  it("is true for a native profile saved with a mode or a registered unit", () => {
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" })).toBe(true);
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "u1" })).toBe(true);
  });
  it("is false for a bare profile id that is not the legacy one but carries neither a mode nor a unit", () => {
    expect(isNativeMachineBlock({ machine_profile_id: "dectro-apilus:xcell-pur" })).toBe(false);
  });
});
