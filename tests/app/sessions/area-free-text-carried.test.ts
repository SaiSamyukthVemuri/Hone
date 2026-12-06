import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { areaDetailColumn, trimmedOrNull } from "@/lib/sessions/area-normalize";

// HON-8 (Sam, 6 Dec, Twin retest): switching an older-style area to MultiPlex turned "Left Chin · left jaw corner" into "Left Chin". The switch makes the replacement
// through the ordinary create, and both the create and the update stored NO free-text detail whenever a structured area set was sent, so the detail was dropped on the
// switch and again on every later edit of an area holding both (a whole-session copy stores both). The chart title renders `areas · detail`
// (session-blocks-view areaTitle), so keeping the column is what keeps the title.
//
// block-actions.ts has no database-mocked harness (see initial-setup-create-path.test.ts), so the stored-column rule is a pure function pinned here by behaviour, and
// its use by BOTH writers is pinned by source. The switch's own carry is pinned in tests/app/sessions/convert-multiplex-actions.test.ts.

const ACTIONS = readFileSync(path.join(process.cwd(), "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts"), "utf8");
/** Comments stripped: prose naming a rule must not satisfy a code claim. */
const CODE = ACTIONS.replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");
const createBody = CODE.slice(CODE.indexOf("export async function createTreatmentAreaWithEntryAction"), CODE.indexOf("export type UpdateAreaWithEntryInput"));
const updateBody = CODE.slice(CODE.indexOf("export async function updateTreatmentAreaWithEntryAction"));

describe("the stored free-text area detail beside a structured area set", () => {
  it("is KEPT when the save carries one or more area rows", () => {
    expect(areaDetailColumn([{ area: "Chin", laterality: "left" }], "left jaw corner")).toBe("left jaw corner");
    expect(areaDetailColumn([{ area: "Chin", laterality: "left" }, { area: "Upper lip", laterality: "center" }], "edge")).toBe("edge");
  });
  it("is cleared only by a save that removes every area", () => {
    expect(areaDetailColumn([], "left jaw corner")).toBeNull();
  });
  it("is kept on the legacy single-area path (no area set sent)", () => {
    expect(areaDetailColumn(null, "left jaw corner")).toBe("left jaw corner");
  });
  it("a carried name or note is stored trimmed, blank as null", () => {
    expect(trimmedOrNull("  Jaw line ")).toBe("Jaw line");
    expect(trimmedOrNull("   ")).toBeNull();
    expect(trimmedOrNull(undefined)).toBeNull();
  });
});

describe("both writers use that rule, and the create stores a carried name and notes", () => {
  it("finds both actions, so nothing below is vacuous", () => {
    expect(createBody).toContain("const blockArgs = {");
    expect(updateBody).toContain("update_block_with_entry");
  });
  it("the create and the update derive the stored detail through areaDetailColumn, never by nulling it beside area rows", () => {
    for (const [name, body] of [["create", createBody], ["update", updateBody]] as const) {
      expect(body, name).toMatch(/const blockCustomDetail = areaDetailColumn\(areaRows, areaCheck\.value\.custom_area_detail\);/);
      expect(body, name).not.toMatch(/areaRows \? null : areaCheck\.value\.custom_area_detail/);
      expect(body, name).toMatch(/custom_area_detail: blockCustomDetail,/);
    }
  });
  it("the create routes the carried name and notes to the allow-listed extra-fields writer (0166 apply_block_extra_fields)", () => {
    const extra = createBody.slice(createBody.indexOf("p_block_extra: {"), createBody.indexOf("p_areas:"));
    expect(extra).toMatch(/block_name: trimmedOrNull\(input\.blockName\),/);
    expect(extra).toMatch(/block_notes: trimmedOrNull\(input\.blockNotes\),/);
  });
  it("the update still never writes the name or notes (a later edit cannot drop what the switch carried)", () => {
    const fields = updateBody.slice(updateBody.indexOf("const blockFields = {"), updateBody.indexOf("update_block_with_entry"));
    expect(fields.length).toBeGreaterThan(100);
    expect(fields).not.toMatch(/block_name|block_notes/);
  });
});
