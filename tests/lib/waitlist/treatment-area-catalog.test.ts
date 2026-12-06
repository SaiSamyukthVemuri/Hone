import { describe, expect, it } from "vitest";
import { AREAS, AREA_REGIONS, OTHER_AREA, PRACTITIONER_ONLY_AREAS } from "@/lib/constants";
import {
  TREATMENT_AREA_IDS,
  TREATMENT_AREA_LABEL,
  TREATMENT_AREA_REGIONS,
  TREATMENT_AREA_SELECTION_MAX,
  canonicalProspectAreaLabels,
  canonicalRegionNames,
  isTreatmentAreaId,
  parseTreatmentAreaIds,
  summariseTreatmentAreas,
  treatmentAreaLabel,
} from "@/lib/waitlist/treatment-area-catalog";

describe("the catalog mirrors lib/constants and drops exactly one member", () => {
  it("holds AREAS minus 'Other' and minus the practitioner-only areas, as a set", () => {
    const labels = TREATMENT_AREA_IDS.map((id) => TREATMENT_AREA_LABEL[id]);
    expect([...labels].sort()).toEqual([...canonicalProspectAreaLabels()].sort());
  });

  it("drops 'Other' and the named practitioner-only areas and NOTHING else", () => {
    const labels = new Set(TREATMENT_AREA_IDS.map((id) => TREATMENT_AREA_LABEL[id]));
    const dropped = AREAS.filter((label) => !labels.has(label));
    expect(dropped).toEqual([...PRACTITIONER_ONLY_AREAS, OTHER_AREA]);
  });

  it("the prospect catalogue is FROZEN at the 21 database ids: Areolas is practitioner-only and absent", () => {
    expect(TREATMENT_AREA_IDS).toHaveLength(21);
    expect(PRACTITIONER_ONLY_AREAS).toEqual(["Areolas"]);
    expect(Object.values(TREATMENT_AREA_LABEL)).not.toContain("Areolas");
    expect(TREATMENT_AREA_REGIONS.flatMap((g) => g.areaIds)).toHaveLength(21);
  });

  it("keeps 'Full face', which AREA_REGIONS omits", () => {
    const groupedInConstants = AREA_REGIONS.flatMap((g) => g.areas);
    expect(groupedInConstants).not.toContain("Full face");
    expect(TREATMENT_AREA_LABEL.full_face).toBe("Full face");
  });

  it("has unique ids and unique labels", () => {
    expect(new Set(TREATMENT_AREA_IDS).size).toBe(TREATMENT_AREA_IDS.length);
    const labels = TREATMENT_AREA_IDS.map((id) => TREATMENT_AREA_LABEL[id]);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("the region grouping partitions the catalog exactly", () => {
  it("names every id once, and no id twice", () => {
    const grouped = TREATMENT_AREA_REGIONS.flatMap((g) => g.areaIds);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped].sort()).toEqual([...TREATMENT_AREA_IDS].sort());
  });

  it("reuses the region NAMES from lib/constants, in order", () => {
    expect(TREATMENT_AREA_REGIONS.map((g) => g.region)).toEqual([
      ...canonicalRegionNames(),
    ]);
  });
});

describe("NEGATIVE CONTROL — an arbitrary string is not a treatment area", () => {
  const rejected = [
    "",
    " ",
    "elbow",
    "Upper lip", // the LABEL, not the id — ids are the wire format
    "Full face",
    "Other", // the one member deliberately removed
    "other",
    "OTHER",
    "upper lip", // space, not underscore
    "UPPER_LIP", // wrong case
    " chin ", // untrimmed
    "chin;drop table",
    "<script>alert(1)</script>",
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "hasOwnProperty",
  ];

  for (const value of rejected) {
    it(`refuses ${JSON.stringify(value)}`, () => {
      expect(isTreatmentAreaId(value)).toBe(false);
      expect(parseTreatmentAreaIds([value])).toEqual({
        ok: false,
        code: "unknown_area",
      });
    });
  }

  it("refuses non-string members", () => {
    for (const value of [null, undefined, 1, true, {}, [], { id: "chin" }]) {
      expect(isTreatmentAreaId(value)).toBe(false);
    }
  });

  it("NON-VACUITY — every real id passes the same guard", () => {
    for (const id of TREATMENT_AREA_IDS) {
      expect(isTreatmentAreaId(id)).toBe(true);
      expect(parseTreatmentAreaIds([id])).toEqual({ ok: true, value: [id] });
    }
  });

  it("a prototype key cannot borrow a label from Object.prototype", () => {
    expect(isTreatmentAreaId("toString")).toBe(false);
    expect(treatmentAreaLabel("chin")).toBe("Chin");
  });
});

describe("NEGATIVE CONTROL — one bad entry refuses the WHOLE selection", () => {
  it("does not silently filter the unknown entry away", () => {
    const mixed = parseTreatmentAreaIds(["chin", "elbow", "neck"]);
    expect(mixed.ok).toBe(false);
    expect(mixed).toEqual({ ok: false, code: "unknown_area" });
  });

  it("refuses even when the unknown entry is last", () => {
    expect(parseTreatmentAreaIds(["chin", "neck", "Other"]).ok).toBe(false);
  });

  it("NON-VACUITY — the same call without the bad entry succeeds", () => {
    expect(parseTreatmentAreaIds(["chin", "neck"])).toEqual({
      ok: true,
      value: ["chin", "neck"],
    });
  });
});

describe("selection shape", () => {
  it("refuses a non-array", () => {
    for (const value of [null, undefined, "chin", 3, { 0: "chin" }]) {
      expect(parseTreatmentAreaIds(value)).toEqual({ ok: false, code: "not_an_array" });
    }
  });

  it("refuses an empty selection", () => {
    expect(parseTreatmentAreaIds([])).toEqual({ ok: false, code: "empty_selection" });
  });

  it("refuses more entries than the catalog holds", () => {
    const tooMany = Array.from({ length: TREATMENT_AREA_SELECTION_MAX + 1 }, () => "chin");
    expect(parseTreatmentAreaIds(tooMany)).toEqual({ ok: false, code: "too_many" });
  });

  it("collapses duplicates rather than refusing them", () => {
    expect(parseTreatmentAreaIds(["chin", "chin", "neck"])).toEqual({
      ok: true,
      value: ["chin", "neck"],
    });
  });

  it("orders by the CATALOG, not by click order", () => {
    const clicked = parseTreatmentAreaIds(["feet", "chin", "back"]);
    expect(clicked).toEqual({ ok: true, value: ["chin", "back", "feet"] });
    expect(parseTreatmentAreaIds(["back", "feet", "chin"])).toEqual(clicked);
  });
});

describe("summary rendering", () => {
  it("reads in catalog order regardless of selection order", () => {
    expect(summariseTreatmentAreas(["feet", "chin"])).toBe("Chin, Feet");
    expect(summariseTreatmentAreas(["chin", "feet"])).toBe("Chin, Feet");
  });

  it("is empty for an empty selection", () => {
    expect(summariseTreatmentAreas([])).toBe("");
  });
});
