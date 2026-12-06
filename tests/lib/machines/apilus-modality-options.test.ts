import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { apilusModalityLabel, APILUS_MODALITIES_BY_MODE } from "@/lib/constants";
import { selectableApilusModalities } from "@/lib/machines/apilus-modality-options";

// Chloe's feedback (via Sam, 6 Dec 2026), checked against Dectro's Apilus comparison chart (tableau-comparatif fr24):
//   Junior 3G: Thermolyse, Flash | pulsed Blend, OmniBlend
//   Senior 3G: Flash, MicroFlash, ip/dv, MultiPlex | pulsed Blend, OmniBlend, MultiBlend
//   xCell Pur: PicoFlash, MeloFlash, ip/dv, MultiPlex, Synchro (optional) | PicoBlend, OmniBlend, MultiBlend, SynchroBlend, EvoluBlend
// Only what Hone stores can be offered (plain Thermolysis, ip/dv and pulsed Blend are not Hone values). What is SELECTABLE narrows by the
// area's chosen machine; a stored value is never dropped, so an old reading still shows and saves back unchanged.
const labels = (xs: readonly string[]) => xs.map(apilusModalityLabel);

describe("the modalities offered for each machine", () => {
  it("xCell (the studio's xCell, labelled Dectro xCell): no MicroFlash and no Flash", () => {
    expect(labels(selectableApilusModalities("thermo", "Dectro xCell", ""))).toEqual(["PicoFlash", "MeloFlash", "MultiPlex", "Synchro"]);
    expect(labels(selectableApilusModalities("blend", "Dectro xCell", ""))).toEqual([
      "PicoBlend",
      "OmniBlend",
      "MultiBlend",
      "Evolution Blend",
      "SynchroBlend",
    ]);
  });
  it("Senior 3G: Flash, MicroFlash and MultiPlex; OmniBlend and MultiBlend", () => {
    expect(labels(selectableApilusModalities("thermo", "Dectro Senior 3G", ""))).toEqual(["MultiPlex", "MicroFlash", "Flash"]);
    expect(labels(selectableApilusModalities("blend", "Dectro Senior 3G", ""))).toEqual(["OmniBlend", "MultiBlend"]);
  });
  it("Junior 3G: Flash; OmniBlend", () => {
    expect(labels(selectableApilusModalities("thermo", "Dectro Junior 3G", ""))).toEqual(["Flash"]);
    expect(labels(selectableApilusModalities("blend", "Dectro Junior 3G", ""))).toEqual(["OmniBlend"]);
  });
  it("no machine chosen, or one Hone cannot place: the list is today's, unchanged", () => {
    for (const model of [null, "", "Saved machine (no longer available)", "Some Other Brand"]) {
      expect(selectableApilusModalities("thermo", model, "")).toEqual([...APILUS_MODALITIES_BY_MODE.thermo]);
      expect(selectableApilusModalities("blend", model, "")).toEqual([...APILUS_MODALITIES_BY_MODE.blend]);
    }
  });
  it("galvanic or no mode offers nothing", () => {
    expect(selectableApilusModalities("galvanic", "Dectro xCell", "")).toEqual([]);
    expect(selectableApilusModalities("", null, "")).toEqual([]);
  });
});

describe("old readings are kept exactly", () => {
  it("a stored mode outside the narrowed set is still offered (so it shows selected and saves back as the same value)", () => {
    const xcell = selectableApilusModalities("thermo", "Dectro xCell", "Microflash");
    expect(xcell).toContain("Microflash");
    expect(xcell.filter((v) => v === "Microflash")).toHaveLength(1);
    expect(selectableApilusModalities("thermo", "Dectro xCell", "Thermoflash")).toContain("Thermoflash");
    expect(selectableApilusModalities("blend", "Dectro Junior 3G", "Picoblend")).toContain("Picoblend");
    // a value inside the set is not duplicated
    expect(selectableApilusModalities("thermo", "Dectro Junior 3G", "Thermoflash")).toEqual(["Thermoflash"]);
  });

  // Browser capture (#2016): a Thermolysis value still in the draft surfaced as "Flash" in the BLEND list after switching mode.
  // Only a value of the mode's own family is kept; the list was never cross-family before this change.
  it("a value from the other family is never added (a Thermolysis draft value does not appear under Blend)", () => {
    expect(selectableApilusModalities("blend", "Dectro xCell", "Thermoflash")).toEqual(["Picoblend", "Omniblend", "Multiblend", "Evolublend", "Synchroblend"]);
    expect(selectableApilusModalities("blend", null, "Microflash")).not.toContain("Microflash");
    expect(selectableApilusModalities("thermo", "Dectro Junior 3G", "Picoblend")).toEqual(["Thermoflash"]);
  });
  it("a saved area's stored machine profile narrows the same way as the chosen model's label", () => {
    // An old xCell area saved MicroFlash: it stays selectable, but nothing else outside the xCell set is offered.
    expect(selectableApilusModalities("thermo", "dectro-apilus:xcell", "Microflash")).toEqual(["Picoflash", "Meloflash", "Multiplex", "Synchro", "Microflash"]);
    expect(selectableApilusModalities("thermo", "dectro-apilus:senior-3g", null)).toEqual(["Multiplex", "Microflash", "Thermoflash"]);
    expect(selectableApilusModalities("blend", "dectro-apilus:junior-3g", null)).toEqual(["Omniblend"]);
  });
  it("keeps the saved and draft choices distinct, deduplicated and in the active family", () => {
    const options = selectableApilusModalities("thermo", "Dectro xCell", "Microflash", "Thermoflash");
    expect(options).toEqual(["Picoflash", "Meloflash", "Multiplex", "Synchro", "Microflash", "Thermoflash"]);
    expect(selectableApilusModalities("thermo", "Dectro xCell", "Microflash", "Microflash")).toEqual(options.slice(0, -1));
    expect(selectableApilusModalities("blend", "Dectro xCell", "Microflash", "Thermoflash")).toEqual(
      selectableApilusModalities("blend", "Dectro xCell", null),
    );
  });
  it("Flash is the label of the stored Thermoflash value; nothing stored is renamed", () => {
    expect(apilusModalityLabel("Thermoflash")).toBe("Flash");
    expect(APILUS_MODALITIES_BY_MODE.thermo).toContain("Thermoflash");
    expect(apilusModalityLabel("Microflash")).toBe("MicroFlash");
  });
  it("the treatment-area form offers the narrowed list for its chosen machine, keeping the stored value", () => {
    const form = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx", "utf8");
    expect(form).toContain("selectableApilusModalities(mode, modelForModes, block?.apilus_modality, draft.apilusModality)");
    expect(form).toContain('selectableApilusModalities("thermo", modelForModes, block?.apilus_modality, draft.apilusModality)');
    // A saved area narrows by its OWN stored model while (or if) the machine panel has not reported one (Chloe, #2016 capture d).
    expect(form).toContain("const modelForModes = chosenModel ?? block?.machine_profile_id ?? null;");
    expect(form).not.toMatch(/\(multiplexSelected \? APILUS_MODALITIES_BY_MODE\.thermo : modalityOptions\)/);
  });
});
