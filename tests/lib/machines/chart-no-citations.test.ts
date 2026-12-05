import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { currentProfile, modeFields } from "@/lib/machines/profile-contract";

// Sam (5 Dec): the Senior and Junior 3G chart stays as clean as xCell Pur: machine picker, modes and reading fields. No manual citations,
// profile version or "Pending studio confirmation". The panel's provenance note is gone (Sam's patch); this pins the other route a citation
// could reach the chart: a field's contract note, printed as help text under the reading. EVERY mode of the current profile is checked, not
// only the ones a browser test happens to open, so a note added later with a page reference is caught here.
const CITATION = /Pending studio confirmation|Profile version|Confirmed against this studio|Manufacturer manual|Operating instructions|specification p\d|Screen p\d|\bp\d{2}\b/;

describe("no manual citation reaches the Senior or Junior 3G chart", () => {
  for (const id of ["dectro-apilus:senior-3g", "dectro-apilus:junior-3g"]) {
    const profile = currentProfile(MACHINE_CATALOGUE, id)!;
    it(`${profile.model} v${profile.version}: every active mode's labels and help text carry no citation`, () => {
      const active = profile.modes.filter((m) => m.availability === "active");
      expect(active.length).toBeGreaterThan(0);
      for (const mode of active) {
        for (const group of nativeFieldGroups(profile, mode)) {
          expect(group.label, `${mode.key} group`).not.toMatch(CITATION);
          for (const f of group.fields) {
            expect(f.label, `${mode.key}.${f.key} label`).not.toMatch(CITATION);
            for (const line of f.advisory) expect(line, `${mode.key}.${f.key} help text`).not.toMatch(CITATION);
          }
        }
      }
    });
  }

  it("the contract itself still carries the evidence: the notes are quiet on entry, not deleted (a published contract never changes)", () => {
    const senior = currentProfile(MACHINE_CATALOGUE, "dectro-apilus:senior-3g")!;
    const junior = currentProfile(MACHINE_CATALOGUE, "dectro-apilus:junior-3g")!;
    const note = (p: typeof senior, mode: string, field: string) => modeFields(p.modes.find((m) => m.key === mode)!).find(({ field: f }) => f.key === field)!.field.note ?? "";
    expect(note(senior, "omniblend", "max_hf")).toMatch(/p20/);
    expect(note(junior, "electrolysis", "galvanic_current")).toMatch(/p16/);
  });
});
