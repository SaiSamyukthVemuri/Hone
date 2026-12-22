import { describe, expect, it } from "vitest";
import {
  EMPTY_CARE_DRAFT,
  careDraftDirty,
  careSavePayload,
  offeredCareShortcuts,
  toggleCareRemoval,
  toggleCareShortcut,
} from "@/lib/sessions/care-selection";

const shortcuts = [
  { id: "s1", label: "Used HydraPlus post treatment" },
  { id: "s2", label: "Aloe applied" },
];
const [S1, S2] = shortcuts;
const live = [{ id: "a1", shortcutId: "s1", label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }];

describe("care selection stays a suggestion until Save", () => {
  it("starts empty: nothing is preselected, not even what the last visit had", () => {
    expect(careDraftDirty(EMPTY_CARE_DRAFT)).toBe(false);
    expect(careSavePayload([], EMPTY_CARE_DRAFT)).toEqual({ seen: [], add: [], addLabels: [], remove: [] });
  });

  it("selecting and unselecting a shortcut leaves nothing to save", () => {
    const d = toggleCareShortcut(toggleCareShortcut(EMPTY_CARE_DRAFT, S2), S2);
    expect(careDraftDirty(d)).toBe(false);
  });

  it("the payload names only what was explicitly selected or explicitly removed, plus the loaded set", () => {
    const d = toggleCareRemoval(toggleCareShortcut(EMPTY_CARE_DRAFT, S2), "a1");
    expect(careSavePayload(live, d)).toEqual({ seen: ["a1"], add: ["s2"], addLabels: ["Aloe applied"], remove: ["a1"] });
  });

  it("leaving a recorded action alone never removes it", () => {
    expect(careSavePayload(live, toggleCareShortcut(EMPTY_CARE_DRAFT, S2)).remove).toEqual([]);
  });

  it("an already recorded shortcut is not offered again, and is dropped from add if it was", () => {
    expect(offeredCareShortcuts(shortcuts, live, EMPTY_CARE_DRAFT).map((s) => s.id)).toEqual(["s2"]);
    expect(careSavePayload(live, toggleCareShortcut(EMPTY_CARE_DRAFT, S1)).add).toEqual([]);
  });

  it("a selected shortcut keeps the wording it was selected with when the owner rewords it", () => {
    const d = toggleCareShortcut(EMPTY_CARE_DRAFT, S2);
    const reworded = [S1, { id: "s2", label: "Aloe declined" }];
    expect(offeredCareShortcuts(reworded, live, d)).toEqual([S2]);
    expect(careSavePayload(live, d)).toMatchObject({ add: ["s2"], addLabels: ["Aloe applied"] });
    expect(offeredCareShortcuts(reworded, live, EMPTY_CARE_DRAFT)).toEqual([{ id: "s2", label: "Aloe declined" }]);
  });

  it("a selected shortcut that was archived meanwhile stays visible and is still sent, so the save can refuse it", () => {
    const d = toggleCareShortcut(EMPTY_CARE_DRAFT, S2);
    expect(offeredCareShortcuts([S1], live, d)).toEqual([S2]);
    expect(careSavePayload(live, d).add).toEqual(["s2"]);
  });
});
