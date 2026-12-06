import { describe, expect, it } from "vitest";
import { AREAS, AREA_REGIONS, OTHER_AREA,  } from "@/lib/constants";
import { BODY_ZONES, zoneForArea } from "@/lib/sessions/body-zones";
import { validateTreatmentArea } from "@/lib/sessions/area-validation";
describe("Areolas is a practitioner area", () => {
  it("is in AREAS before Other, in the Torso region, and in the torso body zone", () => {
    expect(AREAS.indexOf("Areolas")).toBe(AREAS.indexOf(OTHER_AREA) - 1);
    expect(AREA_REGIONS.find((g) => g.region === "Torso")!.areas).toContain("Areolas");
    expect(BODY_ZONES.find((z) => z.id === "torso")!.areas).toContain("Areolas");
    expect(zoneForArea("Areolas")).toBe("torso");
  });
  it("validates as a canonical, non-custom area, case-insensitively", () => {
    expect(validateTreatmentArea("areolas", false)).toEqual({ ok: true, value: "Areolas", custom: false });
  });
  it("historical free text is untouched: 'Areola' under Other stays custom, not rewritten", () => {
    expect(validateTreatmentArea("Areola", true)).toEqual({ ok: true, value: "Areola", custom: true });
    expect(validateTreatmentArea("Areola", false).ok).toBe(false);
    expect(zoneForArea("Areola")).toBe("other");
  });
});
