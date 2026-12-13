import { expect, it } from "vitest";
import { displayArea } from "@/lib/sessions/display-area";
import { blockAreasLabel } from "@/lib/sessions/block-areas";

it("formats area codes for display without changing chart data", () => {
  const area = { area: "upper_lip", laterality: "midline" as const };
  expect(blockAreasLabel([area], {})).toBe("Midline Upper lip");
  expect(area.area).toBe("upper_lip");
  expect(blockAreasLabel(null, { primary_area: "Upper_Lip" })).toBe("Upper lip");
  expect(displayArea("full_face, lower_legs")).toBe("Full face, Lower legs");
  expect(displayArea("Custom_area_1")).toBe("Custom_area_1");
});
