import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CLINICAL_NOTES_CSV_FILENAME,
  CLINICAL_NOTES_CSV_HEADERS,
} from "@/lib/export/clinical-notes";
import {
  expectedCsvFiles,
  exportSpec,
} from "@/lib/export/resource-registry";

const ACTIONS = readFileSync(
  path.resolve(__dirname, "../../../../app/(app)/settings/data/actions.ts"),
  "utf8",
);

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const CODE = codeOnly(ACTIONS);

function clinicalNotesQuery(): string {
  const start = CODE.indexOf('.from("client_clinical_notes")');
  expect(start, "the export must read client_clinical_notes").toBeGreaterThan(-1);
  return CODE.slice(start, CODE.indexOf("]);", start));
}

describe("export wiring: client_clinical_notes reaches the ZIP", () => {
  it("(7) the read is scoped to the acting studio", () => {
    expect(clinicalNotesQuery()).toMatch(/\.eq\("studio_id", studio\.id\)/);
  });

  it("(7) it uses the SAME authenticated client as every other export read", () => {
    expect(CODE).not.toMatch(/createAdminClient/);
    expect(clinicalNotesQuery()).toMatch(/^\.from\("client_clinical_notes"\)/);
    expect(CODE).toMatch(/const supabase = await createClient\(\);/);
  });

  it("(4) history is never collapsed — no limit, no latest-only, no distinct", () => {
    const q = clinicalNotesQuery();
    expect(q).not.toMatch(/\.limit\(/);
    expect(q).not.toMatch(/\.single\(|\.maybeSingle\(/);
    expect(q).not.toMatch(/distinct/i);
  });

  it("(8) it filters no deleted/withdrawn column — the table has none", () => {
    expect(clinicalNotesQuery()).not.toMatch(/\.is\("deleted_at"/);
  });

  it("selects every column the export contract promises", () => {
    const q = exportSpec("client_clinical_notes").includedColumns.join(", ");
    for (const col of [
      "id",
      "client_id",
      "practitioner_id",
      "kind",
      "body",
      "areas",
      "occurred_at",
      "supersedes_note_id",
      "created_at",
    ]) {
      expect(q, `missing column ${col}`).toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it("the CSV is added to the ZIP through the shared rowsToCsv chokepoint", () => {
    expect(CODE).toMatch(
      /writeCsv\(\s*"client_clinical_notes",\s*mapExportRows\(\s*clinicalNotesRes,[\s\S]{0,80}?buildClinicalNoteExportRows\(/,
    );
    const spec = exportSpec("client_clinical_notes");
    expect(spec.file).toBe(CLINICAL_NOTES_CSV_FILENAME);
    expect(spec.csvHeaders).toEqual([...CLINICAL_NOTES_CSV_HEADERS]);
  });

  it("a query error fails the whole export rather than shipping a silent gap", () => {
    const loop = CODE.slice(CODE.indexOf("for (const r of ["));
    expect(loop.slice(0, loop.indexOf("]"))).toMatch(/clinicalNotesRes/);
  });

  it("the README and the audit manifest both name the new file", () => {
    const spec = exportSpec("client_clinical_notes");
    expect(spec.description).toMatch(/clinical narrative/i);
    expect(spec.description).toMatch(/FULL HISTORY/);
    expect(ACTIONS).toMatch(/\$\{disposition\.file\}: \$\{disposition\.description\}/);
    expect(CODE).toMatch(/rowCounts: Object\.fromEntries\(/);
    expect(readFileSync(path.resolve(__dirname, "../../../../lib/audit/governed-writes.ts"), "utf8")).toContain("p_row_counts: { ...input.rowCounts }");
  });

  it("(10) the pre-existing export files are all still written", () => {
    for (const f of [
      "clients.csv",
      "sessions.csv",
      "electrolysis_entries.csv",
      "laser_entries.csv",
      "practitioners.csv",
      "client_pricing.csv",
      "appointments.csv",
      "treatment_plans.csv",
      "treatment_plan_stages.csv",
      "record_keeping_sterile_items.csv",
      "record_keeping_disinfectants.csv",
      "record_keeping_exposure_incidents.csv",
      "record_keeping_audit_events.csv",
      "README.txt",
    ]) {
      const stillWritten =
        f === "README.txt"
          ? CODE.includes('"README.txt"')
          : expectedCsvFiles().has(f) && CODE.includes(`writeCsv("${f.replace(".csv", "")}"`);
      expect(stillWritten, `${f} must still be written`).toBe(true);
    }
  });

  it("the owner-only gate still runs before this new read", () => {
    const gate = CODE.indexOf('practitioner.role !== "owner"');
    expect(gate).toBeGreaterThan(-1);
    expect(CODE.indexOf('.from("client_clinical_notes")')).toBeGreaterThan(gate);
  });

  it("the header list is the one the ZIP actually uses", () => {
    expect(CLINICAL_NOTES_CSV_HEADERS).toContain("supersedes_note_id");
    expect(CLINICAL_NOTES_CSV_HEADERS).toContain("kind");
    expect(CLINICAL_NOTES_CSV_HEADERS).toContain("occurred_at");
    expect(CLINICAL_NOTES_CSV_HEADERS).toContain("created_at");
  });
});
