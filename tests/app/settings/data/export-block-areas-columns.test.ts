import { describe, expect, it } from "vitest";
import { exportBlockAreaColumns } from "@/lib/sessions/block-areas";
import { exportSpec } from "@/lib/export/resource-registry";

describe("electrolysis_entries.csv block area columns", () => {
  it("keeps block_areas as the stored machine value and adds the readable label separately", () => {
    expect(
      exportBlockAreaColumns(
        [
          { area: "upper_lip", laterality: "left" },
          { area: "chin", laterality: "bilateral" },
        ],
        {},
      ),
    ).toEqual({ block_areas: "Left upper_lip; Bilateral chin", block_areas_label: "Left Upper lip; Bilateral chin" });
  });

  it("uses the legacy projection the same way when there are no structured rows", () => {
    expect(exportBlockAreaColumns(null, { primary_area: "full_face", side: "n/a" })).toEqual({
      block_areas: "full_face",
      block_areas_label: "Full face",
    });
  });

  it("writes nothing for a block with no area", () => {
    expect(exportBlockAreaColumns([], {})).toEqual({ block_areas: null, block_areas_label: null });
  });

  it("appends block_areas_label at the end so no existing column moves", () => {
    const headers = exportSpec("electrolysis_entries").csvHeaders;
    expect(headers.at(-1)).toBe("block_areas_label");
    expect(headers.indexOf("block_areas")).toBe(headers.indexOf("block_primary_area") + 2);
    expect(headers.filter((h) => h === "block_areas_label")).toHaveLength(1);
  });
});
