import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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

// The chart and Settings use the same Apilus model names. There is no generic xCell: every xCell entry is an xCell Pur.
const latest = (id: string) => MACHINE_CATALOGUE.filter((p) => p.profileId === id).at(-1)!;
const pur = latest(XCELL_PUR_PROFILE_ID);

describe("chart model names match Settings", () => {
  it("every Settings model with a catalogue profile is labelled with its Settings name", () => {
    const checked = STUDIO_MACHINE_MODELS.filter((m) => MACHINE_CATALOGUE.some((p) => p.profileId === m.modelId));
    expect(checked.map((m) => m.modelId)).toEqual(expect.arrayContaining([XCELL_PUR_PROFILE_ID, "dectro-apilus:senior-3g", "dectro-apilus:junior-3g"]));
    for (const m of checked) expect(machineModelLabel(latest(m.modelId))).toBe(m.name);
  });

  it("xCell Pur and xCell Pro are distinct names", () => {
    expect(machineModelLabel(pur)).toBe("Apilus xCell Pur");
    expect(machineModelLabel({ profileId: XCELL_PRO_PROFILE_ID, manufacturer: "Dectro", model: "xCell Pro", variant: undefined })).toBe("Apilus xCell Pro");
  });

  it("keeps the variant marker on the sandbox Pro fixture", () => {
    expect(machineModelLabel({ profileId: XCELL_PRO_PROFILE_ID, manufacturer: "Dectro", model: "xCell Pro", variant: "QA fixture" })).toBe("Apilus xCell Pro (QA fixture)");
  });
});

describe("an xCell with no registered unit is an Apilus xCell Pur, offered and saved alike", () => {
  it("is offered for a new area under the Settings name", () => {
    expect(legacyMachineOffer(MACHINE_CATALOGUE)).toEqual({ profileId: "dectro-apilus:xcell", label: "Apilus xCell Pur" });
    expect(machineModelLabel(latest("dectro-apilus:xcell"))).toBe("Apilus xCell Pur");
  });

  it("reopens a saved unit-less block with the same name it was offered under", () => {
    const offer = legacyMachineOffer(MACHINE_CATALOGUE)!;
    const label = savedBlockMachineLabel(
      { studio_machine_id: null, machine_profile_id: "dectro-apilus:xcell" },
      { scope: null, devices: [], catalogue: MACHINE_CATALOGUE, legacyMachine: offer },
    );
    expect(label).toBe("Apilus xCell Pur");
  });
});

describe("unit names in the chart", () => {
  it("an xCell Pur unit auto-registered as 'Dectro xCell' shows only its model name", () => {
    expect(machineUnitLabel({ displayName: "Dectro xCell" }, pur)).toBe("Apilus xCell Pur");
  });

  it("a unit named after its model shows the model once", () => {
    expect(machineUnitLabel({ displayName: "Apilus xCell Pur" }, pur)).toBe("Apilus xCell Pur");
  });

  it("an owner-chosen unit name is kept beside the model", () => {
    expect(machineUnitLabel({ displayName: "Room 2" }, pur)).toBe("Room 2 · Apilus xCell Pur");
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
    expect(listed.ok && listed.value.map((m) => m.displayName)).toEqual(["Apilus xCell Pur", "Dectro xCell"]);
    expect(named.ok && named.value.map((m) => m.displayName)).toEqual(["Apilus xCell Pur", "Dectro xCell"]);
  });

  it("the previous treatment card names an auto-registered xCell Pur once", () => {
    const mode = pur.modes[0]!;
    const reading: RecordedReading = {
      captureId: "c1", deviceId: "u1", profileId: pur.profileId, profileVersion: pur.version, modeKey: mode.key, groupKey: "g1", channels: [], revision: 1,
      fieldKey: "k", nativeUnit: null, decimals: 0, value: { kind: "text", value: "x" }, source: "practitioner-entered", recordedAt: null, stageKey: null, position: 0,
    } as unknown as RecordedReading;
    const card = (unit: string) => renderToStaticMarkup(createElement(MachinePriorSetup, { readings: [reading], catalogue: MACHINE_CATALOGUE, unitNames: { u1: unit } }));
    expect(card("Apilus xCell Pur").match(/Apilus xCell Pur/g)).toHaveLength(1);
    expect(card("Room 2")).toMatch(/Room 2.*Apilus xCell Pur/);
  });
});

describe("a MultiPlex area saved without a registered unit", () => {
  const placeholder: StudioDevice = {
    deviceId: "u9", studioId: "s1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: pur.version,
    displayName: "Machine not specified", installedOptions: [], retiredAt: null, isUnspecified: true,
  };
  const reading = {
    captureId: "c1", deviceId: "u9", profileId: pur.profileId, profileVersion: pur.version, modeKey: pur.modes[0]!.key, groupKey: "g1", channels: [], revision: 1,
    fieldKey: "k", nativeUnit: null, decimals: 0, value: { kind: "text", value: "x" }, recordedAt: null, stageKey: null,
  } as unknown as RecordedReading;

  it("reads Apilus xCell Pur, once, in the picker and on the previous treatment card, also when the unit name cannot be read", () => {
    expect(machineUnitLabel(placeholder, pur)).toBe("Apilus xCell Pur");
    for (const unitNames of [{ u9: "Machine not specified" }, {}] as Record<string, string>[]) {
      const html = renderToStaticMarkup(createElement(MachinePriorSetup, { readings: [reading], catalogue: MACHINE_CATALOGUE, unitNames }));
      expect(html.match(/Apilus xCell Pur/g)).toHaveLength(1);
      expect(html).not.toContain("not specified");
    }
  });

  it("the open area names it too, and never says that a machine nobody registered is no longer available", () => {
    const scope = { studioId: "s1", practitionerId: "p1" };
    const area = { studio_machine_id: "u9", machine_profile_id: XCELL_PUR_PROFILE_ID };
    for (const unitNames of [{ u9: "Machine not specified" }, {}] as Record<string, string>[]) {
      expect(savedBlockMachineLabel(area, { scope, devices: [placeholder], catalogue: MACHINE_CATALOGUE, legacyMachine: null, unitNames })).toBe("Apilus xCell Pur");
    }
    const retired = { ...placeholder, deviceId: "u8", displayName: "Room 2", isUnspecified: false, retiredAt: "2026-11-01T00:00:00Z" };
    expect(savedBlockMachineLabel({ ...area, studio_machine_id: "u8" }, { scope, devices: [retired], catalogue: MACHINE_CATALOGUE, legacyMachine: null, unitNames: { u8: "Room 2" } }), "a unit the studio retired still says so").toBe("Room 2 (no longer available)");
  });
});

describe("no other spelling or generic xCell name is left on a screen", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const root = path.resolve(__dirname, "../../..");
  it("the app says xCell, never XCell, Xcell or Pure, and the old automatic name is only the constant that is translated", () => {
    const hits: string[] = [];
    for (const f of ["app", "components", "lib"].flatMap((d) => files(path.join(root, d)))) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?<![A-Za-z-])(?:XCell|Xcell|x-?cell Pure|xCell Pure|Dectro xCell)\b/g)) hits.push(`${path.relative(root, f)}: ${m[0]}`);
    }
    expect(hits).toEqual(["lib/machines/display-name.ts: Dectro xCell"]);
  });
});
