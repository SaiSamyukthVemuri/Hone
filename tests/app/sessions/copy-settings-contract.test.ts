import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const FORM = readFileSync(
  join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx"),
  "utf8",
);
const CONTRACT = readFileSync(
  join(ROOT, "lib/sessions/treatment-setup-snapshot.ts"),
  "utf8",
);

describe("in-form Copy settings uses the shared canonical contract", () => {
  it("imports and applies buildTreatmentSetupDraftPatch + firstLiveEntry", () => {
    expect(FORM).toMatch(
      /import \{[\s\S]*buildTreatmentSetupDraftPatch[\s\S]*firstLiveEntry[\s\S]*\} from "@\/lib\/sessions\/treatment-setup-snapshot"/,
    );
    expect(FORM).toMatch(/firstLiveEntry\(source\.electrolysis_entries\)/);
    expect(FORM).toMatch(
      /buildTreatmentSetupDraftPatch\(source, firstEntry, linkable\)/,
    );
    expect(FORM).toMatch(/setDraft\(\(d\) => \(\{ \.\.\.d, \.\.\.patch \}\)\)/);
  });

  it("copySettings assigns no destination area identity and no outcome of its own", () => {
    const start = FORM.indexOf("function copySettings()");
    const body = FORM.slice(start, FORM.indexOf("\n  }", start));
    for (const forbidden of [
      "primaryArea:",
      "side:",
      "customAreaDetail:",
      "areas:",
      "probeLotNumber:",
      "probeLotConfirmed:",
      "hairsTreated:",
      "comments:",
      "observationChips:",
      "toleranceRating:",
      "reactionType:",
      "numbingStatus:",
    ]) {
      expect(body).not.toContain(forbidden);
    }
  });

  it("the UI still tells the practitioner to confirm a copied lot", () => {
    expect(FORM).toMatch(/lotStatus/);
    expect(FORM).toMatch(/"copied"/);
  });

  it("ORDINARY charting still reads, validates and saves draft.minutes", () => {
    expect(FORM).toMatch(/value=\{draft\.minutes\}/);
    expect(FORM).toMatch(/update\("minutes", e\.target\.value\)/);
    expect(FORM).toMatch(/const min = draft\.minutes\.trim\(\)/);
    expect(FORM).toMatch(/minutesPerformed: minutesNum/);
  });
});

describe("the shared contract itself excludes outcomes + gates by mode", () => {
  it("names only reusable setup fields (block + entry), no outcome columns", () => {
    const code = CONTRACT.split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    for (const forbidden of [
      "hairs_treated",
      "observation_chips",
      "tolerance_rating",
      "reaction_type",
      "caution_note",
      "numbing_status",
      "probe_lot_confirmed",
      "probe_lot_id",
    ]) {
      expect(code).not.toContain(forbidden);
    }
  });
  it("gates readings on the resulting mode and clears pulse delay for single pulse", () => {
    expect(CONTRACT).toMatch(/wantThermo = mode === "thermo" \|\| mode === "blend"/);
    expect(CONTRACT).toMatch(/wantGalv = mode === "galv" \|\| mode === "blend"/);
    expect(CONTRACT).toMatch(/pulseCount != null && pulseCount <= 1 \? "" :/);
    expect(CONTRACT).toMatch(/isGalv \? "" : \(block\.apilus_modality \?\? ""\)/);
  });

  it("carries no minutes key and never reads the source minutes column", () => {
    const code = CONTRACT.split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(code).not.toMatch(/\bminutes:/);
    expect(code).not.toContain("block.minutes_performed");
    expect(code).not.toContain("minutes_performed");
    expect(code).toContain('"machine_frequency"');
    expect(code).toContain('"probe_key"');
    expect(code).toContain('"probe_lot_number"');
  });
});
