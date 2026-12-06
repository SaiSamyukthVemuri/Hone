import { describe, expect, it } from "vitest";
import {
  BODY_ZONES,
  isCanonicalBodyArea,
  zoneForArea,
} from "@/lib/sessions/body-zones";
import { AREA_REGIONS } from "@/lib/constants";
describe("BODY_ZONES map onto existing canonical area keys (no invented areas)", () => {
  const canonical = new Set(AREA_REGIONS.flatMap((g) => g.areas));
  it("covers the broad body zones", () => {
    expect(BODY_ZONES.map((z) => z.id)).toEqual([
      "face",
      "neck",
      "torso",
      "arms",
      "legs",
      "intimate",
      "other",
    ]);
  });
  it("every body-map area is a real AREA_REGIONS key", () => {
    for (const z of BODY_ZONES) {
      for (const area of z.areas) {
        expect(isCanonicalBodyArea(area)).toBe(true);
        expect(canonical.has(area)).toBe(true);
      }
    }
  });
  it("the zones collectively cover every canonical area (nothing dropped)", () => {
    const mapped = new Set(BODY_ZONES.flatMap((z) => z.areas));
    for (const area of canonical) {
      expect(mapped.has(area)).toBe(true);
    }
  });
  it("zoneForArea routes canonical, custom, and empty values", () => {
    expect(zoneForArea("Upper lip")).toBe("face");
    expect(zoneForArea("Underarms")).toBe("arms");
    expect(zoneForArea("Bikini")).toBe("intimate");
    expect(zoneForArea("midline glabella")).toBe("other");
    expect(zoneForArea("")).toBeNull();
    expect(zoneForArea("   ")).toBeNull();
  });
});
describe("PR #279 (item 2): a sub-area no longer floods the whole zone", () => {
  it("underarms maps to the Arms zone (the source of the confusion)", () => {
    expect(zoneForArea("Underarms")).toBe("arms");
    expect(zoneForArea("Forearms")).toBe("arms");
    expect(zoneForArea("Hands")).toBe("arms");
  });
});
