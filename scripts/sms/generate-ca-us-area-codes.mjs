import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export const NANPA_NPA_REPORT_URL = "https://reports.nanpa.com/public/npa_report.csv";

export const US_STATES_AND_DC = new Set([
  "AK", "AL", "AR", "AZ", "CA", "CO", "CT", "DC", "DE", "FL", "GA", "HI", "IA", "ID", "IL", "IN", "KS",
  "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE", "NH", "NJ", "NM", "NV",
  "NY", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VA", "VT", "WA", "WI", "WV", "WY",
]);

export const RULE =
  "ASSIGNED=Yes and USE=G (geographic), COUNTRY=CANADA, or COUNTRY=US with LOCATION a state or DC. " +
  "Assigned codes not yet in service are kept. Excluded: US territories (PR, VI, GU, CNMI, AS), " +
  "the other NANP countries, and every non-geographic code (8YY toll-free, 900, 5XX, 600/622/633, 700, 710).";

function parseCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  cells.push(cell);
  return cells;
}

export function selectAreaCodes(csvText) {
  const lines = csvText.split(/\r?\n/).filter((line) => line.length > 0);
  const fileDateCells = parseCsvLine(lines[0]);
  if (fileDateCells[0] !== "File Date") throw new Error("not a NANPA NPA report: first line is not File Date");
  const header = parseCsvLine(lines[1]);
  const col = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`NANPA NPA report has no ${name} column`);
    return index;
  };
  const [npa, assigned, use, location, country] = ["NPA_ID", "ASSIGNED", "USE", "LOCATION", "COUNTRY"].map(col);
  const canada = [];
  const unitedStates = [];
  for (const line of lines.slice(2)) {
    const cells = parseCsvLine(line);
    if (cells[assigned] !== "Yes" || cells[use] !== "G" || !/^[2-9]\d\d$/.test(cells[npa])) continue;
    if (cells[country] === "CANADA") canada.push(cells[npa]);
    else if (cells[country] === "US" && US_STATES_AND_DC.has(cells[location])) unitedStates.push(cells[npa]);
  }
  return { fileDate: fileDateCells[1], canada: canada.sort(), unitedStates: unitedStates.sort() };
}

function usDate(mmddyyyy) {
  const match = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(mmddyyyy ?? "");
  if (!match) throw new Error(`unreadable NANPA file date: ${mmddyyyy}`);
  return `${match[3]}-${match[1]}-${match[2]}`;
}

function main() {
  const [csvPath, outPath, retrievedAt] = process.argv.slice(2);
  if (!csvPath || !outPath || !retrievedAt) {
    console.error("usage: node scripts/sms/generate-ca-us-area-codes.mjs <npa_report.csv> <out.json> <retrieved-at ISO>");
    process.exit(2);
  }
  const bytes = readFileSync(csvPath);
  const selected = selectAreaCodes(bytes.toString("utf8"));
  const data = {
    source: NANPA_NPA_REPORT_URL,
    sourceFileDate: usDate(selected.fileDate),
    retrievedAt,
    sourceSha256: createHash("sha256").update(bytes).digest("hex"),
    rule: RULE,
    canada: selected.canada,
    unitedStates: selected.unitedStates,
  };
  writeFileSync(outPath, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`canada ${data.canada.length}, unitedStates ${data.unitedStates.length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
