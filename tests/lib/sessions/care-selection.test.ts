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
const live = [{ id: "a1", shortcutId: "s1", label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }];

describe("care selection stays a suggestion until Save", () => {
  it("starts empty: nothing is preselected, not even what the last visit had", () => {
    expect(careDraftDirty(EMPTY_CARE_DRAFT)).toBe(false);
    expect(careSavePayload([], shortcuts, EMPTY_CARE_DRAFT)).toEqual({ seen: [], add: [], addLabels: [], remove: [] });
  });

  it("selecting and unselecting a shortcut leaves nothing to save", () => {
    const d = toggleCareShortcut(toggleCareShortcut(EMPTY_CARE_DRAFT, "s2"), "s2");
    expect(careDraftDirty(d)).toBe(false);
  });

  it("the payload names only what was explicitly selected or explicitly removed, plus the loaded set", () => {
    const d = toggleCareRemoval(toggleCareShortcut(EMPTY_CARE_DRAFT, "s2"), "a1");
    expect(careSavePayload(live, shortcuts, d)).toEqual({ seen: ["a1"], add: ["s2"], addLabels: ["Aloe applied"], remove: ["a1"] });
  });

  it("leaving a recorded action alone never removes it", () => {
    expect(careSavePayload(live, shortcuts, toggleCareShortcut(EMPTY_CARE_DRAFT, "s2")).remove).toEqual([]);
  });

  it("an already recorded shortcut is not offered again, and is dropped from add if it was", () => {
    expect(offeredCareShortcuts(shortcuts, live).map((s) => s.id)).toEqual(["s2"]);
    expect(careSavePayload(live, shortcuts, toggleCareShortcut(EMPTY_CARE_DRAFT, "s1")).add).toEqual([]);
  });
});
