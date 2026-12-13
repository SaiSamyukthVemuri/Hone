import { expect, it } from "vitest";
import { displayArea } from "@/lib/sessions/display-area";
import { blockAreasLabel } from "@/lib/sessions/block-areas";
import { TREATMENT_AREA_IDS, TREATMENT_AREA_LABEL } from "@/lib/waitlist/treatment-area-catalog";

it("formats area codes for display without changing chart data", () => {
  const area = { area: "upper_lip", laterality: "midline" as const };
  expect(blockAreasLabel([area], {})).toBe("Midline Upper lip");
  expect(blockAreasLabel(null, { primary_area: "Upper_Lip" })).toBe("Upper lip");
  expect(displayArea("full_face, lower_legs")).toBe("Full face, Lower legs");
});

it("uses the catalogue's own label for every underscore catalogue code", () => {
  const codes = TREATMENT_AREA_IDS.filter((id) => id.includes("_"));
  expect(codes.length).toBeGreaterThan(0);
  for (const id of codes) expect(displayArea(id)).toBe(TREATMENT_AREA_LABEL[id]);
});

it("never shows a raw underscore code, even one the catalogue does not know", () => {
  expect(displayArea("upper_arms")).toBe("Upper arms");
  expect(displayArea("Custom_area_1")).toBe("Custom area 1");
  expect(displayArea("Left chin, bikini_line")).toBe("Left chin, Bikini line");
});

it("leaves ordinary typed text exactly as entered", () => {
  expect(displayArea("Chin")).toBe("Chin");
  expect(displayArea("cheeks")).toBe("cheeks");
  expect(displayArea("chin (left side)")).toBe("chin (left side)");
  expect(displayArea("")).toBe("");
});
