import { describe, expect, it } from "vitest";
import { readCard } from "@/lib/document-review/card";
import { parseImportText } from "@/lib/import/quick-import";

function values(text: string) {
  return Object.fromEntries(readCard(text).fields.map(field => [field.key, field.value]));
}

describe("paper treatment cards", () => {
  it("maps labelled lines back to the QuickImport columns without inventing contact details", () => {
    const lines = ["Client: Lee Park", "Area: Chin", "Last visit date: 2026-11-25", "Probe: F3", "Reaction: Mild"];
    const { fields, warnings } = readCard(lines.join("\r\n"));
    expect(warnings).toEqual([]);
    expect(fields.map(f => f.source)).toEqual(lines);
    const row = parseImportText([fields.map(f => f.key).join("\t"), fields.map(f => f.value).join("\t")].join("\n"));
    expect(row.ignoredColumns).toEqual([]);
    expect(row.rows).toEqual([{ rowNumber: 1, fields: {
      client_name: "Lee Park", treatment_area: "Chin", last_visit_date: "2026-11-25", probe_type: "F3", reaction: "Mild",
    } }]);
  });

  it("keeps spelling, punctuation and explicit negation", () => {
    const data = values("Patient name: Zoë O’Hara\nPhone: +1 (202) 555-0135\nLot: 00128\nAftercare: NO\nAllergies: None reported");
    expect(data).toEqual({
      client_name: "Zoë O’Hara", phone: "+1 (202) 555-0135", probe_lot: "00128",
      aftercare_marked: "no", allergies: "None reported",
    });
  });

  it("keeps the original evidence for unambiguous calendar conversions", () => {
    expect(readCard("DOB: 29/02/2000").fields).toEqual([
      { key: "date_of_birth", label: "Date of birth", value: "2000-02-29", source: "DOB: 29/02/2000" },
    ]);
  });

  it("drops both dates if a visit predates birth", () => {
    expect(values("Area: Chin\nDOB: 2001-01-01\nLast visit: 1999-11-02")).toEqual({ treatment_area: "Chin" });
  });

  it.each([
    "Name: Test One\nArea: Shin\nClient: Test Two",
    "Name: Test One\nFirst name: Test",
    "Area: Chin\nArea treated: Leg",
    "DOB: illegible\nDOB: 1988-11-11",
    "Area: Arm Name: Test",
    "Area: Arm\fName: Test",
    "Name: Test\n" + "X".repeat(12_001),
  ])("does not combine possible cards or visits (%#)", text => {
    expect(readCard(text).fields).toEqual([]);
    expect(readCard(text).warnings.length).toBeGreaterThan(0);
  });

  it.each([
    "Phone: 555-O123", "DOB: 1/2/2025", "Last visit: 2026-02-29", "Last visit: 12/31/25",
    "Aftercare: ?", "Name: 0scar", "Email: @", "Machine: -", "Machine: +123",
    "Notes: =FORMULA()", "Notes: abc\u202edef", "Notes: a\tb", "source: Jane", "constructor: 42", "chin 5 mins",
  ])("withholds uncertain values and unsupported rows (%#)", text => {
    expect(readCard(text).fields).toEqual([]);
    expect(readCard(text).warnings.length).toBeGreaterThan(0);
  });
});
