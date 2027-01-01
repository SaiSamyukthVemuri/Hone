import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Source-guard: the in-form "Copy settings" control is a CLIENT-SIDE draft
// prefill that assigns no destination area identity and no outcome field, and
// a copied probe lot is NEVER marked confirmed.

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
    const start = FORM.indexOf("function copySettings()");
    const copy = FORM.slice(start, FORM.indexOf("\n  }", start));
    // copySettings builds the patch from the source block's first live entry.
    expect(copy).toMatch(/firstLiveEntry\(source\.electrolysis_entries\)/);
    // The third argument is the set of inventory ids still LINKABLE for the
    // copied probe, so a copy never resurrects an expired/reclassified link.
    expect(copy).toMatch(
      /buildTreatmentSetupDraftPatch\(source, firstEntry, linkable\)/,
    );
    expect(copy).toMatch(/setDraft\(\(d\) => \(\{ \.\.\.d, \.\.\.copyPatchForMachine\(machineKind, patch\) \}\)\)/);
  });

  it("copySettings assigns no destination area identity and no outcome of its own", () => {
    // Isolate the copySettings function body.
    const start = FORM.indexOf("function copySettings()");
    const body = FORM.slice(start, FORM.indexOf("\n  }", start));
    // NOTE ON THE PROBE LOT. `probeLotNumber:` / `probeLotConfirmed:` are listed
    // here because copySettings must not hand-roll them — but that is NOT a
    // claim that the lot is never copied. The shared PATCH owns all three lot
    // keys and does copy the number and (conditionally) the inventory link; see
    // the dedicated truthfulness suite below. This assertion is only that the
    // form has no second, divergent copy path of its own.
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
    // If the lot is replaced, the confirmation prompt is the safety net; losing
    // it would turn a helpful copy into a silent traceability claim.
    expect(FORM).toMatch(/lotStatus/);
    expect(FORM).toMatch(/"copied"/);
  });

  it("ORDINARY charting still reads, validates and saves draft.minutes", () => {
    // Removing minutes from the COPY contract must not remove the field from
    // charting. Without this, the copy fix could be "achieved" by deleting the
    // Minutes input altogether and every other assertion here would still pass.
    expect(FORM).toMatch(/value=\{draft\.minutes\}/);
    expect(FORM).toMatch(/update\("minutes", e\.target\.value\)/);
    expect(FORM).toMatch(/const min = draft\.minutes\.trim\(\)/);
    expect(FORM).toMatch(/minutesPerformed: minutesNum/);
  });
});

describe("the shared contract itself excludes outcomes + gates by mode", () => {
  it("names only reusable setup fields (block + entry), no outcome columns", () => {
    // Strip comments — the header intentionally NAMES the never-copy fields as
    // documentation; the guarantee is that no outcome column appears in code.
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
      // probe_lot_confirmed stays forbidden — a copy is never confirmed. But
      // probe_lot_number + probe_inventory_item_id are now DELIBERATELY part of
      // the contract: the lot travels with the probe.
      "probe_lot_confirmed",
      "probe_lot_id",
    ]) {
      expect(code).not.toContain(forbidden);
    }
  });
});
