import { describe, expect, it } from "vitest";
import { ADDITIONAL_FINDINGS, MERGED_OBSERVATION_CHIPS, hydrateLegacyChips, normalizeChips, toggleFindingChip, verifyStoredChips } from "@/lib/observation-chips";
import { customFinding, FINDING_ROWS, FINDING_VALUES } from "@/lib/sessions/finding-options";
import { notableReactionLabel } from "@/lib/sessions/reaction-unified";

describe("chart findings", () => {
  it("keeps every stored option available exactly once, including historical labels", () => {
    const all = [...FINDING_VALUES, ...ADDITIONAL_FINDINGS];
    expect(all.sort()).toEqual([...MERGED_OBSERVATION_CHIPS].sort());
    expect(new Set(all).size).toBe(all.length);
    expect(normalizeChips(all)).toEqual(all);
    expect(ADDITIONAL_FINDINGS).toEqual(expect.arrayContaining(["Redness (erythema)", "Slight swelling (edema)", "Swelling", "Lots of anagen"]));
  });

  it("distinguishes short labels in saved findings and preserves independent choices", () => {
    const stored = FINDING_ROWS.flatMap(row => row.choices.filter(([label]) => label === "Medium").map(([, value]) => value));
    expect(stored).toEqual(["Medium hair", "Medium density"]);
    const selected = [...stored, "Deep follicles", "Curved follicles", "PIE", "PIH"];
    expect(verifyStoredChips(normalizeChips(selected), selected)).toEqual({ ok: true });
    expect(normalizeChips(["Mild redness", "Redness (erythema)", "Sensitive skin", "Sensitivity"])).toEqual(["Mild redness", "Redness (erythema)", "Sensitive skin", "Sensitivity"]);
  });

  it("replaces a chosen grade or clearance without changing other findings", () => {
    const initial = ["Partial clearance", "Mild redness", "Mild swelling", "Anagen"];
    const changed = ["Intense redness", "Moderate swelling", "Almost full clearance"].reduce(toggleFindingChip, initial);
    expect(changed).toEqual(["Anagen", "Intense redness", "Moderate swelling", "Almost full clearance"]);
    expect(toggleFindingChip(changed, "Moderate swelling")).toEqual(["Anagen", "Intense redness", "Almost full clearance"]);
  });

  it.each(["Intense redness", "Mild swelling", "Moderate swelling", "Intense swelling"])("preserves %s in reaction summaries", label => {
    expect(toggleFindingChip(["No visible reaction"], label)).toEqual([label]);
    expect(toggleFindingChip([label, "PIE"], "No visible reaction")).toEqual(["PIE", "No visible reaction"]);
    expect(notableReactionLabel(null, [[label]])).toBe(label);
  });

  it("never interprets a new finding or custom text in a historical note", () => {
    const note = "Anagen, PIE, Mild swelling, Custom: Dry skin";
    expect(hydrateLegacyChips(note)).toEqual({ chips: [], freeText: note });
    expect(customFinding("  Dry   skin ")).toBe("Custom: Dry skin");
    expect(normalizeChips(["Custom: Dry skin", "Custom: dry skin", "Custom: ", "Custom: " + "x".repeat(61), "unlisted", "constructor"])).toEqual(["Custom: Dry skin"]);
    expect(verifyStoredChips(["Custom: Dry skin"], ["Custom: Dry skin"])).toEqual({ ok: true });
  });
});
