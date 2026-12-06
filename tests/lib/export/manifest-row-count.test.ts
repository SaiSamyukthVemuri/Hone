import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { rowsToCsv } from "@/lib/csv";

const REPO = path.resolve(__dirname, "../../..");

function countCsvRecords(text: string): number {
  let records = 0;
  let inQuotes = false;
  let sawContent = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      sawContent = true;
      continue;
    }
    if (ch === "\r" && text[i + 1] === "\n") {
      records++;
      sawContent = false;
      i++;
      continue;
    }
    if (ch === "\n") {
      records++;
      sawContent = false;
      continue;
    }
    sawContent = true;
  }
  if (sawContent) records++;
  return records;
}

function countDataRecords(csv: string): number {
  return Math.max(0, countCsvRecords(csv) - 1);
}

const HEADERS = ["id", "body"] as const;
const csvFor = (rows: Array<Record<string, unknown>>) =>
  rowsToCsv(HEADERS as unknown as string[], rows);

describe("one logical record always counts as one", () => {
  const cases: Array<{ name: string; body: string }> = [
    { name: "plain row", body: "nothing special" },
    { name: "comma", body: "chin, upper lip, and jawline" },
    { name: "embedded double quote", body: 'client said "it stings"' },
    { name: "embedded LF", body: "line one\nline two" },
    { name: "embedded CRLF", body: "line one\r\nline two" },
    { name: "bare CR", body: "line one\rline two" },
    {
      name: "multiline clinical-note body",
      body:
        'Consultation 2026-05-02\r\n\r\nGoals: full clearance, chin + neck.\r\n' +
        'Client reports "burning" after the last session, so dropped intensity.\r\n' +
        "Plan: 2-week cadence, reassess in 6 visits.",
    },
  ];

  for (const c of cases) {
    it(`${c.name}: 1 row in, 1 record out`, () => {
      const rows = [{ id: "a", body: c.body }];
      expect(countDataRecords(csvFor(rows))).toBe(rows.length);
    });
  }

  it("all of them together: 7 rows in, 7 records out", () => {
    const rows = cases.map((c, i) => ({ id: `id-${i}`, body: c.body }));
    expect(countDataRecords(csvFor(rows))).toBe(rows.length);
  });

  it("NEGATIVE CONTROL: naive newline splitting over-reports the same file", () => {
    const rows = cases.map((c, i) => ({ id: `id-${i}`, body: c.body }));
    const csv = csvFor(rows);
    const naive = Math.max(0, csv.split("\n").filter((l) => l.length > 0).length - 1);
    expect(naive).toBeGreaterThan(rows.length);
    expect(countDataRecords(csv)).toBe(rows.length);
  });

  it("an empty table is zero data records, not minus one", () => {
    expect(countDataRecords(csvFor([]))).toBe(0);
  });
});

describe("the export derives manifest counts from rows, never from bytes", () => {
  const ACTIONS = readFileSync(
    path.join(REPO, "app/(app)/settings/data/actions.ts"),
    "utf8",
  );

  it("counts come from the row collection handed to rowsToCsv", () => {
    expect(ACTIONS).toMatch(/manifestCounts\[spec\.file\] = rows\.length;/);
  });

  it("every CSV written goes through the counting wrapper", () => {
    const writes = ACTIONS.match(/\bwriteCsv\(\n?\s*"[a-z_]+"/g) ?? [];
    expect(writes.length).toBe(22);
    const zipWrites = ACTIONS.match(/zip\.file\(/g) ?? [];
    expect(zipWrites.length).toBe(3);
    expect(ACTIONS).not.toMatch(/zip\.file\([^\n]*\.csv"/);
    const csvCalls = ACTIONS.match(/rowsToCsv\(/g) ?? [];
    expect(csvCalls.length).toBe(1);
  });

  it("and the export refuses when the archive and the registry disagree", () => {
    expect(ACTIONS).toMatch(/auditEmissionParity\(writtenCsvNames, toleratedOmissions\)/);
    expect(ACTIONS).toMatch(/emissionParityError\(parity\)/);
    expect(ACTIONS).not.toMatch(/was written without a recorded/);
  });

  it("the byte-splitting counter is gone from the shared helper", () => {
    const PAGINATE = readFileSync(
      path.join(REPO, "lib/export/paginate.ts"),
      "utf8",
    );
    expect(PAGINATE).not.toMatch(/csvDataRowCount/);
    expect(PAGINATE).not.toMatch(/split\("\\n"\)/);
  });
});
