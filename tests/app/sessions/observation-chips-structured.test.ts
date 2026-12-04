import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { exportSpec } from "@/lib/export/resource-registry";

// Structured observation chips (migration 0108). vitest env is "node" (no DOM),
// so the UI/save wiring is verified by source pins. The behavioral guarantees
// (multi-select persists, deselect removes, hydrate is non-destructive) are unit
// tested in tests/lib/observation-chips.test.ts; the DB contract in
// tests/db/observation-chips.db.test.ts.
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
// The create's pure normalizers live in lib/sessions/area-normalize.ts (moved verbatim, HON-8): the guards read both files as one source.
const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts") + read("lib/sessions/area-normalize.ts");
const ROW = read("components/entry-row.tsx");
const EXPORT = read("app/(app)/settings/data/actions.ts");

describe("block-setup-form — chips are STRUCTURAL state, not derived from text", () => {
  it("chip buttons read/write observationChips via the structured helpers", () => {
    expect(FORM).toMatch(/isChipSelected\(draft\.observationChips, c\)/);
    expect(FORM).toMatch(/toggleFindingChip\(draft\.observationChips, c\)/);
    // The old string/token approach must be gone from this form.
    expect(FORM).not.toMatch(/isCommentSelected|toggleComment/);
  });
  it("draft carries observationChips separately from the free-text comments box", () => {
    expect(FORM).toMatch(/observationChips: string\[\]/);
    expect(FORM).toMatch(/value=\{draft\.comments\}/); // textarea = free-text only
    expect(FORM).toMatch(/observationChips: draft\.observationChips/); // in save payload
  });
  it("edit-load hydrates legacy chip-in-comments records non-destructively (via resolveDisplayChips), folding a legacy reaction into the chips", () => {
    // Chip-loading fix: seeding routes through the shared, tested resolveDisplayChips
    // contract (structured chips OR legacy chips hydrated from comments).
    expect(FORM).toMatch(/resolveDisplayChips\(firstEntry\?\.observation_chips, firstEntry\?\.comments\)/);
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
    // Chip-loading fix: chips + note are resolved once (structured column, else
    // legacy chips hydrated from comments) so legacy rows still render pills.
    expect(ROW).toMatch(/resolveDisplayChips\(entry\.observation_chips, entry\.comments\)/);
    expect(ROW).toMatch(/if \(chips\.length === 0\) return null/); // empty → nothing (no double display)
  });
  it("appears in BOTH the readings variant and the full variant, driven by display.chips", () => {
    expect(ROW.match(/<ObservationChips chips=\{display\.chips\} \/>/g)?.length).toBe(2);
  });
});

describe("data export — record-keeping includes structured chips", () => {
  it("selects, flattens (unified with a folded reaction), and columns observation_chips (comments still exported separately)", () => {
    // TRUTH-01A/F4: the SELECT is declared in EXPORT_SELECTS, keyed by the
    // resource whose CSV those rows become.
    // TRUTH-01A/F7: there is no static select map any more — the audited
    // SELECT is the one the query executes. The durable pin is the registry
    // declaration, which the exporter refuses to contradict at run time.
    for (const column of ["comments", "observation_chips", "created_at"]) {
      expect(exportSpec("electrolysis_entries").includedColumns).toContain(column);
    }
    // Charting unification: the export flattens the UNIFIED findings — the entry's
    // observation_chips PLUS a folded legacy reaction_type from its block — joined
    // for CSV (semicolons, since CSV's delimiter is a comma). Still structured, not
    // free-text.
    expect(EXPORT).toMatch(
      /observation_chips: mergeReactionIntoChips\(\s*\n?\s*e\.observation_chips,\s*\n?\s*b\?\.reaction_type \?\? null,?\s*\n?\s*\)\.join\("; "\)/,
    );
    expect(EXPORT).toMatch(/from "@\/lib\/observation-chips"/); // uses the shared merge contract
    // TRUTH-01A: the CSV header row and the README line are declared in the
    // export resource registry now. The chip column is still emitted, and
    // still separate from the free-text comments column.
    const spec = exportSpec("electrolysis_entries");
    expect(spec.csvHeaders).toContain("observation_chips");
    expect(spec.csvHeaders).toContain("comments");
    expect(spec.description).toMatch(/structured observation chips/);
  });
});
