import { describe, expect, it } from "vitest";
import { MERGED_OBSERVATION_CHIPS, findingRows, normalizeChips, observationChipGroups } from "@/lib/observation-chips";

const groups = observationChipGroups(MERGED_OBSERVATION_CHIPS);
const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));

describe("Sam 18 Dec item 4: redness, swelling and sensitivity are grouped for display only", () => {
  it("groups the redness, swelling and sensitivity choices, in that order, before everything else", () => {
    expect(groups.map((g) => g.label)).toEqual(["Redness", "Swelling", "Sensitivity", "Other observations"]);
    expect(byKey.redness.chips).toEqual(["Redness (erythema)", "Mild redness", "Moderate redness"]);
    expect(byKey.swelling.chips).toEqual(["Slight swelling (edema)", "Swelling"]);
    expect(byKey.sensitivity.chips).toEqual(["Sensitive skin", "Sensitivity"]);
  });

  it("every chip appears exactly once with its stored label unchanged; the rest keep their order", () => {
    const flat = groups.flatMap((g) => g.chips);
    expect([...flat].sort()).toEqual([...MERGED_OBSERVATION_CHIPS].sort());
    expect(new Set(flat).size).toBe(flat.length);
    expect(byKey.more.chips).toEqual(MERGED_OBSERVATION_CHIPS.filter((c) => !["redness", "swelling", "sensitivity"].some((k) => byKey[k].chips.includes(c))));
  });

  it("chips in one group stay independent values: two of them can be recorded together and round-trip as stored", () => {
    expect(normalizeChips(["Mild redness", "Redness (erythema)", "Sensitive skin", "Sensitivity"])).toEqual(["Mild redness", "Redness (erythema)", "Sensitive skin", "Sensitivity"]);
  });

  it("the New view splits the last group into hair, growth and other, and loses no choice", () => {
    const rows = groups.flatMap((g) => findingRows(g, true));
    expect(rows.map((r) => r.label)).toEqual(["Redness", "Swelling", "Sensitivity", "Hair & follicle", "Growth", "Other"]);
    const flat = rows.flatMap((r) => r.chips);
    expect([...flat].sort()).toEqual([...MERGED_OBSERVATION_CHIPS].sort());
    expect(new Set(flat).size).toBe(flat.length);
    expect(rows.find((r) => r.key === "hair")!.chips).toEqual(["Coarse hair", "Fine hair", "Deep follicles", "Curved follicles", "Shallow follicles", "Dehydrated follicles"]);
    expect(rows.find((r) => r.key === "growth")!.chips).toEqual(["Lots of anagen", "Lots of catagen", "Lots of telogen"]);
    expect(groups.flatMap((g) => findingRows(g, false))).toEqual(groups);
  });

  it("a choice nobody sorted yet lands under Other, never nowhere", () => {
    const [more] = observationChipGroups(["A new observation"]);
    expect(findingRows(more, true)).toEqual([{ key: "more", label: "Other", chips: ["A new observation"] }]);
  });

  it("an empty group is left out", () => {
    expect(observationChipGroups(["Coarse hair"]).map((g) => g.key)).toEqual(["more"]);
  });
});
