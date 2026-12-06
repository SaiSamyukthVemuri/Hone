import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const PICKER = read("components/area-picker.tsx");
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const CONSTANTS = read("lib/constants.ts");

describe("visual area picker renders grouped body-area chips", () => {
  it("AreaPicker maps the AREA_REGIONS catalog into grouped chip buttons", () => {
    expect(PICKER).toMatch(/AREA_REGIONS/);
    expect(PICKER).toMatch(/AREA_REGIONS\.map/);
    expect(PICKER).toMatch(/group\.areas\.map/);
    expect(PICKER).toMatch(/aria-pressed/);
  });

  it("AREA_REGIONS provides region-grouped areas + an Other option", () => {
    expect(CONSTANTS).toMatch(/AREA_REGIONS/);
    expect(CONSTANTS).toMatch(/OTHER_AREA/);
    expect(CONSTANTS).toMatch(/region:/);
    expect(CONSTANTS).toMatch(/areas:/);
  });
});

const EDITOR = read("components/multi-area-editor.tsx");

describe("charting form uses the multi-area editor over the shared AreaPicker", () => {
  it("renders the MultiAreaEditor bound to the structured areas set", () => {
    expect(FORM).toMatch(/<MultiAreaEditor/);
    expect(FORM).toMatch(/value=\{draft\.areas\}/);
  });

  it("the multi-area editor uses the AreaPicker to add areas + the areas-treated copy", () => {
    expect(EDITOR).toMatch(/Areas treated with these settings/);
    expect(EDITOR).toMatch(/<AreaPicker/);
  });

  it("stores the structured area model (session_block_areas, migration 0128)", () => {
    expect(FORM).toMatch(/BlockArea/);
    expect(FORM).toMatch(/draft\.areas/);
  });
});

describe("no image storage / upload / drawing / OCR / Jane assets", () => {
  for (const [label, src] of [
    ["area-picker", PICKER],
    ["block-setup-form", FORM],
  ] as const) {
    it(`${label} adds no upload/canvas/sketch/OCR/AI primitive`, () => {
      expect(src).not.toMatch(/type="file"/);
      expect(src).not.toMatch(/FileReader|multipart\/form-data/);
      expect(src).not.toMatch(/<canvas|getContext\(|toDataURL/);
      expect(src).not.toMatch(/tesseract|createWorker|\bOCR\b/i);
    });
    it(`${label} references no Jane CDN/thumbnail asset URL`, () => {
      expect(src).not.toMatch(/jane\.app/i);
      expect(src).not.toMatch(/\/thumbs\//i);
    });
  }
});
