import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const BASE = "app/(app)/clients/[id]/sessions/[sessionId]";
const VIEW = read(`${BASE}/session-blocks-view.tsx`);
const FORM = read(`${BASE}/block-setup-form.tsx`);
const SIMPLE = read(`${BASE}/simplified-entry-form.tsx`);
const LABELS = read("lib/sessions/charting-labels.ts");
describe("A. opening the Add settings block by layout (no writes to open/cancel)", () => {
  it("(#1) a fresh chart starts on the compact CTA in Current view and opens the editor in New view", () => {
    expect(VIEW).not.toMatch(/useState\(blocks\.length === 0\)/);
    expect(VIEW).toContain("const opensReady = blocks.length === 0 || (!chartFinished && !autoEditBlockId);");
    expect(VIEW).toContain('const [adding, setAdding] = useState(() => startAdding || (view === "new" && opensReady))');
    expect(VIEW).toContain("startAdding = false,");
    expect(VIEW).toMatch(/data-testid="add-settings-block-cta"/);
    expect(VIEW).toMatch(/\{adding \? \(\s*\n?\s*<BlockSetupForm/);
  });
  it("(#2/#3) opening and cancelling are pure state toggles — neither calls a server action", () => {
    expect(VIEW).toMatch(/onClick=\{openBlank\}/);
    expect(VIEW).toMatch(/const openBlank = \(\) => \{\s*if \(!closeOthers\(\)\) return;/);
    expect(VIEW).toMatch(/onCancel=\{\(\) => setAdding\(false\)\}/);
    expect(VIEW).not.toMatch(/createSessionBlockAction|createTreatmentAreaWithEntryAction/);
  });
  it("(#4) saving still flows through the existing trusted create action (one block)", () => {
    expect(FORM).toMatch(/createTreatmentAreaWithEntryAction|createSessionBlockAction/);
    const creates =
      FORM.match(/createTreatmentAreaWithEntryAction\(/g)?.length ?? 0;
    const createsAlt = FORM.match(/createSessionBlockAction\(/g)?.length ?? 0;
    expect(creates + createsAlt).toBeGreaterThanOrEqual(1);
  });
  it("(#5) existing blocks stay summarized + editable (unchanged)", () => {
    expect(VIEW).toMatch(/blocks\.map\(\(block\) => \(/);
    expect(VIEW).toMatch(/const \[editing, setEditing\] = useState\(autoEdit\)/);
    expect(VIEW).toMatch(/autoEdit = false,/);
    expect(VIEW).toMatch(/autoEditBlockId = null,/);
    expect(VIEW).toMatch(/autoEdit=\{block\.id === autoEditBlockId\}/);
  });
});
describe("B. one unified observations & skin response box (charting unification)", () => {
  it("(#6) observations and skin response are ONE merged multi-select box", () => {
    expect(FORM).toMatch(/\{OBSERVATIONS_RESPONSE_HEADING\}/);
    expect(FORM).toMatch(/\{OBSERVATIONS_RESPONSE_HELPER\}/);
    expect(FORM).not.toMatch(/\{TREATMENT_OBSERVATIONS_HEADING\}/);
    expect(FORM).not.toMatch(/\{CLIENT_RESPONSE_HEADING\}/);
    expect(FORM).not.toMatch(/\{TREATMENT_OBSERVATIONS_HELPER\}/);
    expect(FORM).not.toMatch(/\{CLIENT_RESPONSE_HELPER\}/);
    expect(FORM).toMatch(/observationChipGroups\(MERGED_OBSERVATION_CHIPS\)\.map/);
    expect(FORM).toMatch(/toggleFindingChip\(draft\.observationChips, c\)/);
    expect(FORM).toMatch(/isChipSelected\(draft\.observationChips, c\)/);
    expect(FORM).not.toMatch(/REACTION_TYPES\.map/);
    expect(FORM).not.toMatch(/update\("reactionType", draft\.reactionType === r \? "" : r\)/);
    expect(FORM).toMatch(/<SelectedObservations chips=\{draft\.observationChips\}/);
  });
  it("(#7) the merged vocabulary is the single chip source (presets + reaction labels), no split lists", () => {
    expect(FORM.match(/observationChipGroups\(MERGED_OBSERVATION_CHIPS\)\.map/g)?.length).toBe(1);
    expect(FORM).not.toMatch(/COMMON_COMMENTS\.map/);
    expect(FORM).not.toMatch(/REACTION_TYPES\.map/);
    expect(FORM).toMatch(/update\("observationChips", toggleFindingChip\(draft\.observationChips, c\)\)/);
    expect(FORM).not.toMatch(/toggleChip\([^)]*reactionType/);
    expect(FORM).not.toMatch(/update\("reactionType",/);
  });
  it("the payload folds reaction into the chips but never invents/loses a reaction_type", () => {
    expect(FORM).toMatch(/observationChips: draft\.observationChips/);
    expect(FORM).not.toMatch(/reactionType: draft\.reactionType \|\| null/);
    expect(FORM).toMatch(/reactionType:\s*\n?\s*draft\.reactionType &&/);
    expect(FORM).toMatch(/isReactionType\(draft\.reactionType\) &&/);
    expect(FORM).toMatch(
      /isChipSelected\([\s\S]{0,60}reactionTypeLabel\(draft\.reactionType as ReactionType\)/,
    );
    expect(FORM).toMatch(/\? draft\.reactionType\s*\n?\s*: null/);
  });
});
describe("C. larger, resizable Additional notes (multiline, no restrictive cap, no overflow)", () => {
  for (const [name, src, rows, minH] of [
    ["BlockSetupForm", FORM, 8, "12rem"],
    ["SimplifiedEntryForm", SIMPLE, 8, "12rem"],
  ] as const) {
    it(`(#9/#10) ${name} Additional notes is taller (rows=${rows}/min-h-[${minH}]), vertically resizable, full-width, uncapped`, () => {
      const idx = src.indexOf('data-testid="additional-notes"');
      expect(idx).toBeGreaterThan(-1);
      const region = src.slice(Math.max(0, idx - 300), idx + 400);
      expect(region).toMatch(new RegExp(`rows=\\{${rows}\\}`));
      expect(region).toMatch(new RegExp(`min-h-\\[${minH}\\]`));
      expect(region).toMatch(/resize-y/);
      expect(region).toMatch(/w-full/);
      expect(region).toMatch(/value=\{draft\.comments\}/);
      expect(region).not.toMatch(/maxLength/);
    });
  }
});
describe("D. consistency + single-source terminology (BlockSetupForm ≡ SimplifiedEntryForm ≡ saved display)", () => {
  it("(#11) both active charting forms use the shared label module", () => {
    for (const src of [FORM, SIMPLE]) {
      expect(src).toMatch(/from "@\/lib\/sessions\/charting-labels"/);
      expect(src).toMatch(/\{ADDITIONAL_NOTES_HEADING\}/);
    }
    expect(FORM).toMatch(/\{OBSERVATIONS_RESPONSE_HEADING\}/);
    expect(SIMPLE).toMatch(/\{OBSERVATIONS_RESPONSE_HEADING\}/);
    expect(FORM).toMatch(/from "@\/lib\/sessions\/charting-labels"/);
    expect(SIMPLE).toMatch(/from "@\/lib\/sessions\/charting-labels"/);
    expect(VIEW).not.toMatch(/\{CLIENT_RESPONSE_HEADING\}/);
    expect(VIEW).toMatch(/Client tolerance:/);
    expect(VIEW).toMatch(/Legacy skin response:/);
  });
  it("the shared module keeps observations multi-select vs response single-select factual", () => {
    expect(LABELS).toMatch(/Tap all that apply/);
    expect(LABELS).toMatch(/Choose one/);
  });
});
describe("E. scope containment (#12) — no payment/scheduling/notifications/inventory/provider changes", () => {
  it("the charting UI files touch none of those surfaces", () => {
    for (const src of [VIEW, FORM, SIMPLE]) {
      expect(src).not.toMatch(/stripe|payment_charge|manual_fee/i);
      expect(src).not.toMatch(/appointment_id|mark_appointment|reschedule/i);
      expect(src).not.toMatch(/practitioner_notifications|dedupe_key/i);
      expect(src).not.toMatch(/probe_lots\b|electrolysis_entries\.probe_lot_id/);
    }
  });
});
