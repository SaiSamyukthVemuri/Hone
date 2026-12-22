import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MachinePriorSetup } from "../../../components/machines/machine-prior-setup";
import { savedBlockMachineLabel } from "../../../lib/machines/block-machine-label";
import { MACHINE_CATALOGUE } from "../../../lib/machines/catalogue";
import { machineModelLabel, machineUnitLabel } from "../../../lib/machines/display-name";
import { legacyMachineOffer } from "../../../lib/machines/legacy-machine";
import { listStudioMachines, machinesByIds, type MachineDb, type RecordedReading } from "../../../lib/machines/machine-queries";
import type { StudioDevice } from "../../../lib/machines/selection";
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

describe("stored unit names are read with their Settings name", () => {
  const PUR_ROW = { id: "u1", studio_id: "s1", machine_profile_id: XCELL_PUR_PROFILE_ID, machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null };
  const SENIOR_ROW = { ...PUR_ROW, id: "u2", machine_profile_id: "dectro-apilus:senior-3g" };
  function dbReturning(rows: ReadonlyArray<Record<string, unknown>>): MachineDb {
    let columns: string[] = [];
    const q: Record<string, unknown> = {};
    for (const m of ["eq", "is", "in", "order", "limit"]) q[m] = () => q;
    q.select = (list: string) => { columns = list.split(",").map((c) => c.trim()); return q; };
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))), error: null }).then(res);
    return { from: () => q } as unknown as MachineDb;
  }

  it("the registered list in Settings and the names on saved records agree, and an owner's own name is untouched", async () => {
    const listed = await listStudioMachines(dbReturning([PUR_ROW, SENIOR_ROW]), "s1");
    const named = await machinesByIds(dbReturning([PUR_ROW, SENIOR_ROW]), "s1", ["u1", "u2"]);
    expect(listed.ok && listed.value.map((m) => m.displayName)).toEqual(["Apilus XCell Pur", "Dectro xCell"]);
    expect(named.ok && named.value.map((m) => m.displayName)).toEqual(["Apilus XCell Pur", "Dectro xCell"]);
  });

  it("the previous treatment card names an auto-registered xCell Pur once", () => {
    const mode = pur.modes[0]!;
    const reading: RecordedReading = {
      captureId: "c1", deviceId: "u1", profileId: pur.profileId, profileVersion: pur.version, modeKey: mode.key, groupKey: "g1", channels: [], revision: 1,
      fieldKey: "k", nativeUnit: null, decimals: 0, value: { kind: "text", value: "x" }, source: "practitioner-entered", recordedAt: null, stageKey: null, position: 0,
    } as unknown as RecordedReading;
    const card = (unit: string) => renderToStaticMarkup(createElement(MachinePriorSetup, { readings: [reading], catalogue: MACHINE_CATALOGUE, unitNames: { u1: unit } }));
    expect(card("Apilus XCell Pur").match(/Apilus XCell Pur/g)).toHaveLength(1);
    expect(card("Room 2")).toMatch(/Room 2.*Apilus XCell Pur/);
  });
});

describe("a record made with no registered machine never names a Pur (MultiPlex placeholder)", () => {
  const placeholder: StudioDevice = {
    deviceId: "u9", studioId: "s1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: pur.version,
    displayName: "Machine not specified", installedOptions: [], retiredAt: null, isUnspecified: true,
  };

  it("the picker label is generic, while a registered Pur keeps its name", () => {
    expect(machineUnitLabel(placeholder, pur)).toBe("Machine not specified · Apilus XCell");
    expect(machineUnitLabel({ ...placeholder, displayName: "Room 2", isUnspecified: false }, pur)).toBe("Room 2 · Apilus XCell Pur");
  });

  it("the previous treatment card is generic", () => {
    const reading = {
      captureId: "c1", deviceId: "u9", profileId: pur.profileId, profileVersion: pur.version, modeKey: pur.modes[0]!.key, groupKey: "g1", channels: [], revision: 1,
      fieldKey: "k", nativeUnit: null, decimals: 0, value: { kind: "text", value: "x" }, recordedAt: null, stageKey: null,
    } as unknown as RecordedReading;
    const html = renderToStaticMarkup(createElement(MachinePriorSetup, { readings: [reading], catalogue: MACHINE_CATALOGUE, unitNames: { u9: "Machine not specified" } }));
    expect(html).toContain("Apilus XCell");
    expect(html).not.toContain("Apilus XCell Pur");
  });
});
