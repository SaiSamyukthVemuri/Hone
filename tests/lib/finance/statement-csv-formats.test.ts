import { describe, expect, it } from "vitest";
import { CSV_BOM, STATEMENT_CSV_COLUMNS, STATEMENT_CSV_COLUMNS_V2, parseStatementCsvFormat, statementCsv, statementCsvFileName, statementCsvLines } from "@/lib/finance/statement-csv";
import { buildStatementDocument, collectedFigures, paidSummaryLine, type BuildDocumentInput } from "@/lib/finance/statement-document";
import { legacyFixtureDocument } from "./fixtures/statement-csv-legacy";

const MAIN_LEGACY_CSV = [
  "Statement (not an invoice)",
  "\"Prepared by Hone for Studio, One\"",
  "Studio,\"Studio, One\"",
  "Client,Ada Lovelace",
  "Selection,Full history",
  "Prepared,2026-11-30",
  "Currency,CAD",
  "Visits,5",
  "Paid,315.00",
  "Refunded,145.00",
  "Waived,0.00",
  "Balance,\"Balance due is not shown yet. It appears once every visit's payment is recorded: paid, waived, or noted as still owed against a recorded fee.\"",
  "Note,2 upcoming bookings have payments recorded. They are not listed on this statement because the bookings have not happened yet.",
  "",
  "row_type,date,time,service,practitioner,fee_state,fee,state,reasons,paid,refunded,waived,owed,currency",
  "Visit,2026-11-02,10:00,Service A,Practitioner One,Agreed fee,100.00,Paid,,100.00,0.00,0.00,,CAD",
  "Visit,2026-11-03,10:00,\"'=HYPERLINK(\"\"x\"\"), \"\"Tricky\"\"\",Practitioner One,Agreed fee,100.00,Paid,,100.00,30.00,0.00,,CAD",
  "Visit,2026-11-04,10:00,Service A,Practitioner One,Agreed fee,100.00,Payment not confirmed,A refund was recorded; what is still owed is not confirmed,0.00,100.00,0.00,,CAD",
  "Visit,2026-11-05,10:00,Service A,Practitioner One,Agreed fee,100.00,Payment not confirmed,No payment recorded,0.00,0.00,0.00,,CAD",
  "Visit,2026-11-06,10:00,Service A,Practitioner One,Agreed fee,80.00,Not paid,,50.00,0.00,0.00,30.00,CAD",
  "Payment on an uncompleted booking,2026-11-07,,,,Fee not recorded,,Paid,,40.00,15.00,0.00,,CAD",
  "No-show fee,2026-11-08,,,,Charged,25.00,Paid,,25.00,0.00,0.00,,CAD",
  "Not completed,2026-11-07,10:00,Service A,Practitioner One,,,Not completed,,,,,,CAD",
  "",
].join("\n");

describe("the default statement CSV is the legacy format, byte for byte what main produced", () => {
  it("statementCsv(doc, 2) with no format equals main's output exactly, BOM included", () => {
    expect(statementCsv(legacyFixtureDocument(), 2)).toBe(`${CSV_BOM}${MAIN_LEGACY_CSV}`);
  });
  it("format 'legacy' is the same bytes", () => {
    expect(statementCsv(legacyFixtureDocument(), 2, "legacy")).toBe(`${CSV_BOM}${MAIN_LEGACY_CSV}`);
  });
  it("the legacy file name is unchanged", () => {
    expect(statementCsvFileName({ kind: "month", month: "2026-11" })).toBe("statement-2026-11.csv");
    expect(statementCsvFileName({ kind: "full_history" })).toBe("statement-full-history.csv");
  });
});

describe("format v2 carries Gross collected, Refunded and Net collected", () => {
  const d = legacyFixtureDocument();
  const rows = statementCsvLines(d, 2, "v2");
  const hdr = (k: string) => rows.find((r) => r[0] === k)?.[1];
  const head = rows.findIndex((r) => r[0] === "row_type");
  it("the header rows are Gross collected, Refunded, Net collected, with no Paid row", () => {
    const c = collectedFigures(d);
    expect([hdr("Gross collected"), hdr("Refunded"), hdr("Net collected")]).toEqual(["415.00", "145.00", "270.00"]);
    expect(c).toEqual({ grossCents: 41500, refundedCents: 14500, netCents: 27000 });
    expect(rows.some((r) => r[0] === "Paid")).toBe(false);
    expect(rows.slice(8, 11).map((r) => r[0])).toEqual(["Gross collected", "Refunded", "Net collected"]);
  });
  it("the columns name gross_collected where legacy says paid; everything else is the legacy column order", () => {
    expect([...STATEMENT_CSV_COLUMNS_V2]).toEqual([...STATEMENT_CSV_COLUMNS].map((c) => (c === "paid" ? "gross_collected" : c)));
    expect(rows[head]).toEqual([...STATEMENT_CSV_COLUMNS_V2]);
  });
  it("each row's gross_collected counts a refunded payment, and the rows sum to the header", () => {
    const at = (n: string) => rows[head].indexOf(n);
    const body = rows.slice(head + 1);
    const sum = (i: number) => body.reduce((n, r) => n + Math.round(Number(r[i] || 0) * 100), 0);
    expect(body.map((r) => r[at("gross_collected")])).toEqual(["100.00", "100.00", "100.00", "0.00", "50.00", "40.00", "25.00", ""]);
    expect(body[4][at("state")]).toBe("Part paid");
    expect(body[4][at("owed")]).toBe("30.00");
    expect([sum(at("gross_collected")), sum(at("refunded"))]).toEqual([41500, 14500]);
  });
  it("money in gross_collected stays an unquoted number in the file", () => {
    const text = statementCsv(d, 2, "v2");
    expect(text.startsWith(CSV_BOM)).toBe(true);
    expect(text).toContain("\nVisit,2026-11-04,10:00,Service A,Practitioner One,Agreed fee,100.00,Payment not confirmed,A refund was recorded; what is still owed is not confirmed,100.00,100.00,0.00,,CAD\n");
  });
  it("the v2 file name says v2, so it never overwrites a legacy download", () => {
    expect(statementCsvFileName({ kind: "month", month: "2026-11" }, "v2")).toBe("statement-2026-11-v2.csv");
    expect(statementCsvFileName({ kind: "full_history" }, "v2")).toBe("statement-full-history-v2.csv");
  });
  it("keeps a confirmed unpaid visit with zero collected distinct from a partial payment", () => {
    const r = buildStatementDocument({
      studioId: "studio-1",
      identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
      client: { id: "client-1", name: "Ada Lovelace" },
      scope: { kind: "full_history" },
      currency: "cad",
      preparedOn: "2026-11-30",
      visits: [{
        appointmentId: "u1", clientId: "client-1", localDate: "2026-11-03", localTime: "10:00",
        startsAt: "2026-11-03T15:00:00Z", serviceName: "Service A", scheduledMinutes: 60,
        practitionerId: "prac-1", practitionerName: "Practitioner One",
        feeCandidates: [{ source: "settlement_quote", cents: 8000 }],
        lines: [{ kind: "still_owes_note", cents: null, source: "settlement" }],
      }],
      feeItems: [],
    } as BuildDocumentInput);
    if (!r.ok) throw new Error(r.error);
    expect(r.document.visits[0]).toMatchObject({ state: "confirmed_unpaid", paidCents: 0, owedCents: 8000 });
    const data = statementCsvLines(r.document, 0, "v2");
    const header = data.findIndex((r) => r[0] === "row_type");
    const visit = data[header + 1];
    expect(visit[data[header].indexOf("state")]).toBe("Not paid");
    expect(visit[data[header].indexOf("owed")]).toBe("80.00");
  });
  it("the #1827 payment-only path: $100 cash, $40 split refund on an uncompleted booking reads 100 / 40 / 60", () => {
    const r = buildStatementDocument({
      studioId: "studio-1",
      identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
      client: { id: "client-1", name: "Ada Lovelace" },
      scope: { kind: "full_history" },
      currency: "cad",
      preparedOn: "2026-11-30",
      visits: [{ appointmentId: "u1", clientId: "client-1", localDate: "2026-11-03", localTime: "10:00", startsAt: "2026-11-03T15:00:00Z", serviceName: "Service A", scheduledMinutes: 60, practitionerId: "prac-1", practitionerName: "Practitioner One", eligibility: "not_completed", feeCandidates: [], lines: [] }],
      feeItems: [{ appointmentId: "u1", clientId: "client-1", localDate: "2026-11-03", startsAt: "2026-11-03T15:00:00Z", reason: "uncompleted_booking_payment", feeCandidates: [], lines: [{ kind: "collected_cash", cents: 10000, source: "settlement" }, { kind: "refunded_partial", cents: 4000, source: "card" }] }],
    } as BuildDocumentInput);
    if (!r.ok) throw new Error(r.error);
    const v2 = statementCsvLines(r.document, 0, "v2");
    const h = (k: string) => v2.find((x) => x[0] === k)?.[1];
    expect([h("Gross collected"), h("Refunded"), h("Net collected")]).toEqual(["100.00", "40.00", "60.00"]);
    expect(paidSummaryLine(r.document, (c) => `$${(c / 100).toFixed(2)}`)).toBe("Gross collected $100.00 · Refunded $40.00 · Net collected $60.00");
  });
});

describe("parseStatementCsvFormat: absent is legacy, v2 is explicit, anything else is refused", () => {
  it.each([
    [[], "legacy"],
    [["legacy"], "legacy"],
    [["v2"], "v2"],
    [["V2"], null],
    [["v3"], null],
    [[""], null],
    [["v2", "v2"], null],
  ] as const)("%j -> %s", (values, want) => {
    expect(parseStatementCsvFormat([...values])).toBe(want);
  });
});
