import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Structured observation chips (migration 0108). vitest env is "node" (no DOM),
// so the UI/save wiring is verified by source pins. The behavioral guarantees
// (multi-select persists, deselect removes, hydrate is non-destructive) are unit
// tested in tests/lib/observation-chips.test.ts; the DB contract in
// tests/db/observation-chips.db.test.ts.
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
const DRAFT = read("lib/sessions/block-draft.ts");
// The create's pure normalizers live in lib/sessions/area-normalize.ts (moved verbatim, HON-8): the guards read both files as one source.
const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts") + read("lib/sessions/area-normalize.ts");
const ROW = read("components/entry-row.tsx");

const picker = read("components/finding-picker.tsx");
describe("block-setup-form — chips are STRUCTURAL state, not derived from text", () => {
  it("chip buttons read/write observationChips via the structured helpers", () => {
    expect(FORM).toMatch(/<FindingPicker\s+chips=\{draft\.observationChips\}/);
    expect(picker).toMatch(/isChipSelected\(chips, c\)/);
    expect(picker).toMatch(/toggleFindingChip\(chips, c\)/);
    // The old string/token approach must be gone from this form.
    expect(FORM).not.toMatch(/isCommentSelected|toggleComment/);
  });
  it("draft carries observationChips separately from the free-text comments box", () => {
    expect(DRAFT).toMatch(/observationChips: string\[\]/);
    expect(FORM).toMatch(/value=\{draft\.comments\}/); // textarea = free-text only
    expect(FORM).toMatch(/observationChips: draft\.observationChips/); // in save payload
  });
  it("edit-load preserves comments separately from selections (via recordedFindings), folding a legacy reaction into the chips", () => {
    // Chip-loading fix: seeding routes through the shared, tested recordedFindings
    // contract (only structured chips, with the original note intact).
    expect(FORM).toMatch(/recordedFindings\(firstEntry\?\.observation_chips, firstEntry\?\.comments\)/);
    expect(FORM).toMatch(/comments: hydrated\.freeText/);
    // Charting unification: observationChips is seeded from the hydrated chips AND a
    // legacy reaction_type folded in (shown as a selected chip) — still never
    // destructive to the stored row.
    expect(FORM).toMatch(/observationChips: mergeReactionIntoChips\(hydrated\.chips, block\.reaction_type\)/);
  });
});

describe("block-actions — persists chips structurally + preserves comments", () => {
  it("EntryReadingsInput carries observationChips and normalizedChips writes them", () => {
    expect(ACTIONS).toMatch(/observationChips\?: string\[\] \| null/);
    expect(ACTIONS).toMatch(/function normalizedChips\(r: \{ observationChips\?: string\[\] \| null \}\): string\[\]/);
    expect(ACTIONS).toMatch(/normalizeChips\(r\.observationChips\)/);
  });
  it("every electrolysis_entries write sets observation_chips ALONGSIDE comments", () => {
    // L18 Phase 2: the three direct writes (2 inserts + 1 update) collapsed into
    // TWO command calls — create_block_with_entry and update_block_with_entry —
    // because the command itself chooses insert vs update. The property is
    // unchanged and still exactly asserted: every write site sends chips
    // ALONGSIDE comments, so neither can be forgotten at one of them.
    // One further command supplies neither field. Keep that pair explicit too.
    expect(ACTIONS.match(/p_comments:/g)).toHaveLength(3);
    expect(ACTIONS).toMatch(/p_comments: null,\s*p_observation_chips: null,/);
    expect(ACTIONS.match(/p_observation_chips:/g)).toHaveLength(3);
    expect(ACTIONS).toMatch(/p_comments: normalizedComments\(readings\),\s*p_observation_chips: normalizedChips\(readings\),/);
    expect(ACTIONS).toMatch(/p_comments: commentsForEntryEdit\(readings, updatingEntry\),\s*p_observation_chips: normalizedChips\(readings\),/);
  });
  it("chips count toward 'a reading was entered'", () => {
    expect(ACTIONS).toMatch(/Array\.isArray\(r\.observationChips\) && r\.observationChips\.length > 0/);
  });
});

describe("entry-row — chips render as their own pills; legacy rows unaffected", () => {
  it("renders an ObservationChips block driven by recordedFindings (structured selections)", () => {
    expect(ROW).toMatch(/function ObservationChips/);
    // Chip-loading fix: chips + note are resolved once (structured column and full text).
    expect(ROW).toMatch(/recordedFindings\(entry\.observation_chips, entry\.comments\)/);
    expect(ROW).toMatch(/if \(chips\.length === 0\) return null/); // empty → nothing (no double display)
  });
  it("appears in BOTH the readings variant and the full variant, driven by display.chips", () => {
    expect(ROW.match(/<ObservationChips chips=\{display\.chips\} \/>/g)?.length).toBe(2);
  });
});
