import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { exportSpec } from "@/lib/export/resource-registry";

function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts");
const ROW = read("components/entry-row.tsx");
const EXPORT = read("app/(app)/settings/data/actions.ts");

describe("block-setup-form — chips are STRUCTURAL state, not derived from text", () => {
  it("chip buttons read/write observationChips via the structured helpers", () => {
    expect(FORM).toMatch(/isChipSelected\(draft\.observationChips, c\)/);
    expect(FORM).toMatch(/toggleFindingChip\(draft\.observationChips, c\)/);
    expect(FORM).not.toMatch(/isCommentSelected|toggleComment/);
  });
  it("draft carries observationChips separately from the free-text comments box", () => {
    expect(FORM).toMatch(/observationChips: string\[\]/);
    expect(FORM).toMatch(/value=\{draft\.comments\}/);
    expect(FORM).toMatch(/observationChips: draft\.observationChips/);
  });
  it("edit-load hydrates legacy chip-in-comments records non-destructively (via resolveDisplayChips), folding a legacy reaction into the chips", () => {
    expect(FORM).toMatch(/resolveDisplayChips\(firstEntry\?\.observation_chips, firstEntry\?\.comments\)/);
    expect(FORM).toMatch(/comments: hydrated\.freeText/);
    expect(FORM).toMatch(/observationChips: mergeReactionIntoChips\(hydrated\.chips, block\.reaction_type\)/);
  });
});

describe("block-actions — persists chips structurally + preserves comments", () => {
  it("EntryReadingsInput carries observationChips and normalizedChips writes them", () => {
    expect(ACTIONS).toMatch(/observationChips\?: string\[\] \| null/);
    expect(ACTIONS).toMatch(/function normalizedChips\(r: EntryReadingsInput\): string\[\]/);
    expect(ACTIONS).toMatch(/normalizeChips\(r\.observationChips\)/);
  });
  it("every electrolysis_entries write sets observation_chips ALONGSIDE comments", () => {
    const commentsWrites = ACTIONS.match(/p_comments: normalizedComments\(readings\),/g) ?? [];
    const chipWrites = ACTIONS.match(/p_observation_chips: normalizedChips\(readings\),/g) ?? [];
    expect(commentsWrites.length).toBe(2);
    expect(chipWrites.length).toBe(2);
    expect(ACTIONS).not.toMatch(/comments: normalizedComments\(readings\),\n(?![\s\S]{0,80}observation_chips)/);
  });
  it("chips count toward 'a reading was entered'", () => {
    expect(ACTIONS).toMatch(/Array\.isArray\(r\.observationChips\) && r\.observationChips\.length > 0/);
  });
});

describe("entry-row — chips render as their own pills; legacy rows unaffected", () => {
  it("renders an ObservationChips block driven by resolveDisplayChips (structured OR legacy comments)", () => {
    expect(ROW).toMatch(/function ObservationChips/);
    expect(ROW).toMatch(/resolveDisplayChips\(entry\.observation_chips, entry\.comments\)/);
    expect(ROW).toMatch(/if \(chips\.length === 0\) return null/);
  });
  it("appears in BOTH the readings variant and the full variant, driven by display.chips", () => {
    expect(ROW.match(/<ObservationChips chips=\{display\.chips\} \/>/g)?.length).toBe(2);
  });
});

describe("data export — record-keeping includes structured chips", () => {
  it("selects, flattens (unified with a folded reaction), and columns observation_chips (comments still exported separately)", () => {
    for (const column of ["comments", "observation_chips", "created_at"]) {
      expect(exportSpec("electrolysis_entries").includedColumns).toContain(column);
    }
    expect(EXPORT).toMatch(
      /observation_chips: mergeReactionIntoChips\(\s*\n?\s*e\.observation_chips,\s*\n?\s*b\?\.reaction_type \?\? null,?\s*\n?\s*\)\.join\("; "\)/,
    );
    expect(EXPORT).toMatch(/from "@\/lib\/observation-chips"/);
    const spec = exportSpec("electrolysis_entries");
    expect(spec.csvHeaders).toContain("observation_chips");
    expect(spec.csvHeaders).toContain("comments");
    expect(spec.description).toMatch(/structured observation chips/);
  });
});
