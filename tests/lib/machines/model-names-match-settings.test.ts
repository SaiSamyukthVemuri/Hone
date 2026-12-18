import { describe, expect, it } from "vitest";
import { savedBlockMachineLabel } from "../../../lib/machines/block-machine-label";
import { MACHINE_CATALOGUE } from "../../../lib/machines/catalogue";
import { machineModelLabel, machineUnitLabel } from "../../../lib/machines/display-name";
import { legacyMachineOffer } from "../../../lib/machines/legacy-machine";
import { STUDIO_MACHINE_MODELS, XCELL_PRO_PROFILE_ID } from "../../../lib/machines/studio-machine-settings";
import { XCELL_PUR_PROFILE_ID } from "../../../lib/machines/xcell-pur";

// HON-81 (Chloe, 27 Nov): the chart and Settings use the same Apilus model names, and a record with no
// registered unit never guesses whether it was a Pur or a Pro.
const latest = (id: string) => MACHINE_CATALOGUE.filter((p) => p.profileId === id).at(-1)!;
const pur = latest(XCELL_PUR_PROFILE_ID);

describe("chart model names match Settings", () => {
  it("every Settings model with a catalogue profile is labelled with its Settings name", () => {
    const checked = STUDIO_MACHINE_MODELS.filter((m) => MACHINE_CATALOGUE.some((p) => p.profileId === m.modelId));
    expect(checked.map((m) => m.modelId)).toEqual(expect.arrayContaining([XCELL_PUR_PROFILE_ID, "dectro-apilus:senior-3g", "dectro-apilus:junior-3g"]));
    for (const m of checked) expect(machineModelLabel(latest(m.modelId))).toBe(m.name);
  });

  it("xCell Pur and xCell Pro are distinct names", () => {
    expect(machineModelLabel(pur)).toBe("Apilus XCell Pur");
    expect(machineModelLabel({ profileId: XCELL_PRO_PROFILE_ID, manufacturer: "Dectro", model: "xCell Pro", variant: undefined })).toBe("Apilus XCell Pro");
  });

  it("keeps the variant marker on the sandbox Pro fixture", () => {
    expect(machineModelLabel({ profileId: XCELL_PRO_PROFILE_ID, manufacturer: "Dectro", model: "xCell Pro", variant: "QA fixture" })).toBe("Apilus XCell Pro (QA fixture)");
  });
});

describe("the unit-less xCell route is generic, offered and saved alike", () => {
  it("is offered for a new area as Apilus XCell, with no variant", () => {
    expect(legacyMachineOffer(MACHINE_CATALOGUE)).toEqual({ profileId: "dectro-apilus:xcell", label: "Apilus XCell" });
  });

  it("reopens a saved unit-less block with the same name it was offered under", () => {
    const offer = legacyMachineOffer(MACHINE_CATALOGUE)!;
    const label = savedBlockMachineLabel(
      { studio_machine_id: null, machine_profile_id: "dectro-apilus:xcell" },
      { scope: null, devices: [], catalogue: MACHINE_CATALOGUE, legacyMachine: offer },
    );
    expect(label).toBe("Apilus XCell");
  });
});

describe("unit names in the chart", () => {
  it("an xCell Pur unit auto-registered as 'Dectro xCell' shows only its model name", () => {
    expect(machineUnitLabel({ displayName: "Dectro xCell" }, pur)).toBe("Apilus XCell Pur");
  });

  it("a unit named after its model shows the model once", () => {
    expect(machineUnitLabel({ displayName: "Apilus XCell Pur" }, pur)).toBe("Apilus XCell Pur");
  });

  it("an owner-chosen unit name is kept beside the model", () => {
    expect(machineUnitLabel({ displayName: "Room 2" }, pur)).toBe("Room 2 · Apilus XCell Pur");
  });

  it("'Dectro xCell' on a non-xCell unit is the owner's own name and is kept", () => {
    expect(machineUnitLabel({ displayName: "Dectro xCell" }, latest("dectro-apilus:senior-3g"))).toBe("Dectro xCell · Apilus Senior 3G");
  });
});
