import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const ACTIONS =
  readFileSync(path.join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts"), "utf8") +
  readFileSync(path.join(ROOT, "lib/sessions/area-normalize.ts"), "utf8");
const FORM = readFileSync(
  path.join(
    ROOT,
    "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
  ),
  "utf8",
);
const VIEW = readFileSync(
  path.join(
    ROOT,
    "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
  ),
  "utf8",
);
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const ACTIONS_CODE = codeOnly(ACTIONS);
describe("block actions: response validation and persistence", () => {
  it("validates tolerance via isToleranceRating and rejects bad values", () => {
    expect(ACTIONS_CODE).toMatch(/!isToleranceRating\(rating\)/);
    expect(ACTIONS_CODE).toMatch(
      /Tolerance rating must be a whole number from 1 to 5\./,
    );
  });
  it("validates reaction via isReactionType and rejects unknown values", () => {
    expect(ACTIONS_CODE).toMatch(/!isReactionType\(reaction\)/);
    expect(ACTIONS_CODE).toMatch(/Pick a skin response from the list\./);
  });
  it("a caution note implies the caution flag", () => {
    expect(ACTIONS_CODE).toMatch(
      /Boolean\(input\.cautionForNextSession\) \|\| cautionNote !== null/,
    );
  });
  it("CREATE validates the response before the write and carries the columns", () => {
    const createBody = ACTIONS_CODE.slice(
      ACTIONS_CODE.indexOf("export async function createTreatmentAreaWithEntryAction"),
      ACTIONS_CODE.indexOf("export type UpdateAreaWithEntryInput"),
    );
    const checkIdx = createBody.indexOf("normalizeClinicalResponse(input)");
    const writeIdx = createBody.indexOf('"create_block_with_entry"');
    expect(checkIdx).toBeGreaterThan(-1);
    expect(writeIdx).toBeGreaterThan(checkIdx);
    expect(createBody).toMatch(/\.\.\.responseCheck\.columns,/);
    expect(createBody).toMatch(/p_block: blockFields/);
  });
  it("EDIT validates the response before writing the columns (via blockFields / the 0129 RPC)", () => {
    const updateBody = ACTIONS_CODE.slice(
      ACTIONS_CODE.indexOf("export async function updateTreatmentAreaWithEntryAction"),
    );
    const checkIdx = updateBody.indexOf("normalizeClinicalResponse(input)");
    const colsIdx = updateBody.indexOf("...responseCheck.columns,");
    expect(checkIdx).toBeGreaterThan(-1);
    expect(colsIdx).toBeGreaterThan(checkIdx);
    expect(updateBody).toMatch(/rpc\("update_block_with_entry"/);
    expect(updateBody).toMatch(/p_block: blockFields/);
    expect(updateBody).not.toMatch(/\.update\(blockFields\)/);
  });
  it("both input types accept the optional response fields", () => {
    const hits = ACTIONS.match(/toleranceRating\?: number \| null;/g) ?? [];
    expect(hits.length).toBe(3);
  });
});
describe("block form: optional capture, round-trip on edit", () => {
  it("renders tolerance + observations; area-level caution UI is gone but data round-trips (PR #199 shape)", () => {
    expect(FORM).toMatch(/Client tolerance/);
    expect(FORM).toMatch(/How did the client tolerate this area\?/);
    expect(FORM).not.toMatch(/Caution for next session/);
    expect(FORM).not.toMatch(/Anything to watch next time\?/);
    expect(FORM).toMatch(/cautionForNextSession: block\.caution_for_next_session \?\? false/);
    expect(FORM).toMatch(/cautionNote: draft\.cautionNote\.trim\(\) \|\| null/);
  });
  it("edit mode initializes the draft from the stored block (round-trip)", () => {
    expect(FORM).toMatch(
      /toleranceRating:\s*\n?\s*block\.tolerance_rating != null \? String\(block\.tolerance_rating\) : ""/,
    );
    expect(FORM).toMatch(/reactionType: block\.reaction_type \?\? ""/);
    expect(FORM).toMatch(
      /cautionForNextSession: block\.caution_for_next_session \?\? false/,
    );
  });
  it("both submit paths send the response payload", () => {
    const spreads = FORM.match(/\.\.\.clinicalResponse,/g) ?? [];
    expect(spreads.length).toBe(3);
  });
});
describe("blocks view: old null records render without clutter", () => {
  it("response lines are gated on recorded values", () => {
    expect(VIEW).toMatch(/\{block\.tolerance_rating != null && \(/);
    expect(VIEW).toMatch(/Client tolerance: /);
    expect(VIEW).toMatch(
      /if \(!legacyReaction && !block\.reaction_notes\) return null;/,
    );
    expect(VIEW).toMatch(/isReactionType\(block\.reaction_type\)/);
    expect(VIEW).toMatch(/Legacy skin response: /);
    expect(VIEW).toMatch(
      /\{\(block\.caution_for_next_session \|\| block\.caution_note\) && \(/,
    );
  });
  it("caution renders with its note when present", () => {
    expect(VIEW).toMatch(/Caution for next session/);
  });
});
