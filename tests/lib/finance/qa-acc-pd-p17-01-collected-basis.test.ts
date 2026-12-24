import { describe, expect, it } from "vitest";
import { buildStatementDocument, paidSummaryLine, type DocumentVisitInput } from "@/lib/finance/statement-document";
import { statementCsvLines } from "@/lib/finance/statement-csv";
import { AMOUNT_KINDS, type StatementKind, type StatementMoneyLine } from "@/lib/finance/statement";

// Acceptance for PD-P17-01: Gross collected, Refunded and Net collected are three distinct, named figures.
const line = (kind: StatementKind, cents: number, source: StatementMoneyLine["source"] = "settlement"): StatementMoneyLine =>
  ({ kind, cents: AMOUNT_KINDS.includes(kind) ? cents : null, source });
const visit = (id: string, lines: StatementMoneyLine[]): DocumentVisitInput => ({
  appointmentId: id, clientId: "client-1", localDate: "2026-11-10", localTime: "10:00", startsAt: "2026-11-10T15:00:00Z",
  serviceName: "Service A", scheduledMinutes: 30, practitionerId: "prac-1", practitionerName: "Practitioner One",
  feeCandidates: [{ source: "settlement_quote", cents: 10000 }], lines,
});
const doc = (visits: DocumentVisitInput[]) => {
  const r = buildStatementDocument({ studioId: "s", identity: { studioName: "Studio", legalEntityName: null, address: null, contactEmail: null },
    client: { id: "client-1", name: "Client One" }, scope: { kind: "full_history" }, currency: "CAD", preparedOn: "2026-11-30", visits });
  if (!r.ok) throw new Error(r.error);
  return r.document;
};
const csvFigure = (d: ReturnType<typeof doc>, label: RegExp) => {
  const row = statementCsvLines(d, 0, "v2").find((l) => label.test(l[0] ?? ""));
  return row ? Math.round(Number(row[1]) * 100) : undefined;
};
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

const CASES = [
  { name: "$100 cash, $30 refunded", visits: () => [visit("a", [line("collected_cash", 10000), line("refunded_partial", 3000)])], gross: 10000, refunded: 3000, net: 7000 },
  { name: "$100 card, fully refunded", visits: () => [visit("b", [line("refunded_card_session", 10000, "card")])], gross: 10000, refunded: 10000, net: 0 },
  { name: "both on one statement", visits: () => [visit("a", [line("collected_cash", 10000), line("refunded_partial", 3000)]), visit("b", [line("refunded_card_session", 10000, "card")])], gross: 20000, refunded: 13000, net: 7000 },
];

describe("PD-P17-01 acceptance: the CSV header names Gross collected, Refunded and Net collected", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const d = doc(c.visits());
      expect(csvFigure(d, /^gross collected$/i)).toBe(c.gross);
      expect(csvFigure(d, /^refunded$/i)).toBe(c.refunded);
      expect(csvFigure(d, /^net collected$/i)).toBe(c.net);
    });
  }
  it("no header figure is left with the ambiguous label Paid", () => {
    expect(statementCsvLines(doc(CASES[0].visits()), 0, "v2").some((l) => l[0] === "Paid")).toBe(false);
  });
});

describe("PD-P17-01 acceptance: the printed and spoken summary line says which figure it is", () => {
  it("a partial refund reads as net collected, never as an unlabelled paid amount", () => {
    const s = paidSummaryLine(doc(CASES[0].visits()), fmt);
    expect(s).toMatch(/net collected/i);
    expect(s).toContain("$70.00");
    expect(s).not.toMatch(/\$100\.00 paid/);
  });
});
