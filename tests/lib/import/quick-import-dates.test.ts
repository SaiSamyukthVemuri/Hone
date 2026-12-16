import { describe, expect, it } from "vitest";
import { findImportDateErrors, parseDateLoose, parseImportText, toMemoryInsertFields } from "@/lib/import/quick-import";

// Independent reference: a real calendar date, checked without the code under test.
function isRealDate(iso: string): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

describe("QA-P7-01: the import date parser only returns real calendar dates", () => {
  it.each(["2024-02-30", "2023-02-29", "2024-04-31", "31/04/2024", "30/02/2025", "2024-06-31", "11/31/2024"])(
    "%s is not accepted as a date",
    (raw) => {
      expect(parseDateLoose(raw)).toBeNull();
    },
  );

  it("property: every date it returns exists (seeded sweep of y/m/d)", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const bad: string[] = [];
    for (let i = 0; i < 5000; i++) {
      const y = 1930 + rnd(100);
      const m = 1 + rnd(12);
      const d = 1 + rnd(31);
      for (const raw of [`${y}-${m}-${d}`, `${d}/${m}/${y}`, `${m}/${d}/${y}`]) {
        const out = parseDateLoose(raw);
        if (out !== null && !isRealDate(out)) bad.push(`${raw} -> ${out}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it("keeps real dates working, including 29 February in a leap year", () => {
    expect(parseDateLoose("2024-02-29")).toBe("2024-02-29");
    expect(parseDateLoose("29/02/2024")).toBe("2024-02-29");
    expect(parseDateLoose("2024-04-30")).toBe("2024-04-30");
  });

  it("uses Gregorian leap years and preserves four-digit years", () => {
    expect(parseDateLoose("0000-01-01")).toBeNull();
    expect(parseDateLoose("0096-02-29")).toBe("0096-02-29");
    expect(parseDateLoose("1900-02-29")).toBeNull();
    expect(parseDateLoose("2000-02-29")).toBe("2000-02-29");
  });

  it("an impossible last-visit date is kept as text, not sent as a date", () => {
    const parsed = parseImportText("Client name,Email,Treatment area,Last visit date\nMaya R,maya@x.com,Chin,31/04/2024\n");
    const mem = toMemoryInsertFields(parsed.rows[0], "other")!;
    expect({ occurred_on: mem.occurred_on, occurred_on_text: mem.occurred_on_text }).toEqual({
      occurred_on: null,
      occurred_on_text: "31/04/2024",
    });
  });

  it("reports invalid dates without blocking approximate visit history or blank optional fields", () => {
    const { rows } = parseImportText([
      "Name,DOB,Last visit date",
      "One,03/04/2024,last spring",
      "Two,,03/04/2024",
      "Three,,31/00/2024",
      "Four,,",
    ].join("\n"));
    expect(findImportDateErrors(rows)).toEqual([
      { rowNumber: 1, field: "date_of_birth" },
      { rowNumber: 3, field: "last_visit_date" },
    ]);
  });
});
