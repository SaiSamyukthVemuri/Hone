import { describe, expect, it } from "vitest";
import {
  NO_DEFAULT,
  chooseDefault,
  draftsEqual,
  machineAvailability,
  planMachinesSave,
  toggleMachine,
} from "@/lib/machines/studio-machines-draft";

const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";

describe("the Machines draft", () => {
  it("turning off the default leaves no default; no other machine is ever chosen for the owner", () => {
    const off = toggleMachine({ enabled: [PUR, SEN], defaultModel: SEN }, SEN, false, SEN);
    expect(off).toEqual({ enabled: [PUR], defaultModel: NO_DEFAULT });
    expect(toggleMachine(off, JUN, true, SEN), "turning on another machine does not make it the default").toEqual({ enabled: [PUR, JUN], defaultModel: NO_DEFAULT });
    expect(toggleMachine(off, SEN, true, SEN), "turning the saved default back on undoes the change").toEqual({ enabled: [PUR, SEN], defaultModel: SEN });
  });
  it("turning a machine that is not the default on or off changes only its switch", () => {
    const d = { enabled: [PUR], defaultModel: PUR };
    const on = toggleMachine(d, SEN, true, PUR);
    expect(on).toEqual({ enabled: [PUR, SEN], defaultModel: PUR });
    expect(toggleMachine(on, SEN, false, PUR)).toEqual(d);
  });
  it("the default can only be a machine that is on", () => {
    const d = { enabled: [PUR, SEN], defaultModel: PUR };
    expect(chooseDefault(d, SEN)).toEqual({ enabled: [PUR, SEN], defaultModel: SEN });
    expect(chooseDefault(d, JUN)).toEqual(d);
  });
  it("two drafts with the same switches in another order are equal; any switch or default difference is a change", () => {
    expect(draftsEqual({ enabled: [PUR, SEN], defaultModel: PUR }, { enabled: [SEN, PUR], defaultModel: PUR })).toBe(true);
    expect(draftsEqual({ enabled: [PUR, SEN], defaultModel: PUR }, { enabled: [PUR, SEN], defaultModel: SEN })).toBe(false);
    expect(draftsEqual({ enabled: [PUR], defaultModel: PUR }, { enabled: [PUR, SEN], defaultModel: PUR })).toBe(false);
  });
  it("a save turns machines on, then sets the default, then turns machines off, so every step is one the database accepts", () => {
    expect(planMachinesSave({ enabled: [PUR], defaultModel: PUR }, { enabled: [SEN], defaultModel: SEN })).toEqual([
      { kind: "model", modelId: SEN, enabled: true },
      { kind: "default", modelId: SEN },
      { kind: "model", modelId: PUR, enabled: false },
    ]);
    expect(planMachinesSave({ enabled: [PUR, SEN], defaultModel: PUR }, { enabled: [SEN, PUR], defaultModel: PUR })).toEqual([]);
  });
});

describe("which machines can be switched on (the existing publication gate)", () => {
  const modes = [
    { key: "thermolysis", label: "Thermolysis" },
    { key: "flash", label: "Flash Thermo" },
    { key: "omniblend", label: "OmniBlend" },
  ];
  it("a model with no chart settings of its own (xCell Pro) is locked", () => {
    expect(machineAvailability({ chartable: false, gated: false, published: null, modes: [] })).toEqual({ lock: "Not published yet.", unavailableModes: [] });
  });
  it("a gated 3G model with no published mode is locked; a failed read locks it too", () => {
    expect(machineAvailability({ chartable: true, gated: true, published: [], modes }).lock).toBe("Not published yet.");
    expect(machineAvailability({ chartable: true, gated: true, published: null, modes }).lock).toBe("Availability could not be checked. Reload the page.");
  });
  it("a gated 3G model with some modes published can be switched on and names the modes that are not available yet", () => {
    expect(machineAvailability({ chartable: true, gated: true, published: ["flash"], modes })).toEqual({ lock: null, unavailableModes: ["Thermolysis", "OmniBlend"] });
    expect(machineAvailability({ chartable: true, gated: true, published: ["flash", "thermolysis", "omniblend"], modes })).toEqual({ lock: null, unavailableModes: [] });
  });
  it("a model outside the gate (xCell Pur) is never locked", () => {
    expect(machineAvailability({ chartable: true, gated: false, published: null, modes: [] })).toEqual({ lock: null, unavailableModes: [] });
  });
});
