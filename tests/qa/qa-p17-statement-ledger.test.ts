import { describe, expect, it } from "vitest";
import {
  buildStatementDocument,
  keptCents,
  partialRefundedCents,
  refundPendingCents,
  toCsvRows,
  type DocumentVisitInput,
  type FeeItemInput,
} from "@/lib/finance/statement-document";
import { statementCsvLines } from "@/lib/finance/statement-csv";
import { statementMoneySummary } from "@/lib/billing/visit-money";
import { AMOUNT_KINDS, type StatementKind, type StatementMoneyLine } from "@/lib/finance/statement";

const COLLECT: StatementKind[] = ["collected_card_session", "collected_cash", "collected_e_transfer", "collected_other_external"];
const line = (kind: StatementKind, cents: number, source: StatementMoneyLine["source"] = "settlement"): StatementMoneyLine => ({ kind, cents: AMOUNT_KINDS.includes(kind) ? cents : null, source });

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Ledger = { collected: number; refunded: number };

function makeVisit(i: number, r: () => number, ledger: Ledger): DocumentVisitInput {
  const lines: StatementMoneyLine[] = [];
  const shape = Math.floor(r() * 4);
  const amt = 1000 + Math.floor(r() * 20) * 500;
  if (shape === 0) {
    lines.push(line(COLLECT[Math.floor(r() * COLLECT.length)], amt));
    ledger.collected += amt;
  } else if (shape === 1) {
    lines.push(line("refunded_card_session", amt, "card"));
    ledger.collected += amt;
    ledger.refunded += amt;
  } else if (shape === 2) {
    const part = 500 * (1 + Math.floor(r() * (amt / 500 - 1)));
    lines.push(line("collected_cash", amt), line("refunded_partial", part));
    ledger.collected += amt;
    ledger.refunded += part;
  } else {
    const a = amt;
    const b = 1000;
    lines.push(line("collected_card_session", a, "card"), line("collected_cash", b));
    ledger.collected += a + b;
  }
  const day = String(1 + (i % 28)).padStart(2, "0");
  return {
    appointmentId: `appt-${i}`,
    clientId: "client-1",
    localDate: `2026-11-${day}`,
    localTime: "10:00",
    startsAt: `2026-11-${day}T15:00:00Z`,
    serviceName: "Service A",
    scheduledMinutes: 30,
    practitionerId: "prac-1",
    practitionerName: "Practitioner One",
    feeCandidates: [{ source: "settlement_quote", cents: lines.reduce((n, l) => n + (l.kind.startsWith("collected") || l.kind.startsWith("refunded_card") ? l.cents ?? 0 : 0), 0) }],
    lines,
  };
}

function build(visits: DocumentVisitInput[], feeItems: FeeItemInput[] = []) {
  const r = buildStatementDocument({
    studioId: "studio-1",
    identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
    client: { id: "client-1", name: "Client One" },
    scope: { kind: "full_history" },
    currency: "CAD",
    preparedOn: "2026-11-30",
    visits,
    feeItems,
  });
  if (!r.ok) throw new Error(r.error);
  return r.document;
}

describe("QA-P17 statement totals against an independent ledger", () => {
  for (const seed of [1, 7, 42, 99, 2026]) {
    it(`seed ${seed}: collected, refunded and net match the ledger`, () => {
      const r = rng(seed);
      const ledger: Ledger = { collected: 0, refunded: 0 };
      const visits = Array.from({ length: 12 }, (_, i) => makeVisit(i, r, ledger));
      const d = build(visits);
      const m = statementMoneySummary(d.totals, partialRefundedCents(d), d.awaiting.length, refundPendingCents(d));
      expect(m.collectedCents).toBe(ledger.collected);
      expect(m.refundedCents).toBe(ledger.refunded);
      expect(m.netCents).toBe(ledger.collected - ledger.refunded);
      const kept = d.visits.reduce((n, v) => n + keptCents(v), 0);
      expect(kept).toBe(ledger.collected - ledger.refunded);
    });
  }

  it("CSV visit rows add up to the CSV header totals, and the header matches the ledger", () => {
    const r = rng(5);
    const ledger: Ledger = { collected: 0, refunded: 0 };
    const visits = Array.from({ length: 10 }, (_, i) => makeVisit(i, r, ledger));
    const d = build(visits);
    const rows = toCsvRows(d, "gross");
    const [head, ...body] = rows;
    const grossAt = head.indexOf("gross_collected_cents");
    const refAt = head.indexOf("refunded_cents");
    expect(grossAt).toBeGreaterThanOrEqual(0);
    const sum = (at: number) => body.reduce((n, row) => n + (typeof row[at] === "number" ? (row[at] as number) : 0), 0);
    const lines = statementCsvLines(d, 0, "v2");
    const hdr = (k: string) => Math.round(Number(lines.find((l) => l[0] === k)?.[1]) * 100);
    expect(sum(grossAt)).toBe(hdr("Gross collected"));
    expect(sum(refAt)).toBe(hdr("Refunded"));
    expect([hdr("Gross collected"), hdr("Refunded"), hdr("Net collected")]).toEqual([ledger.collected, ledger.refunded, ledger.collected - ledger.refunded]);
  });
});

describe("QA-P17 one definition: the CSV header and the screen summary give the same three figures (PD-P17-01)", () => {
  for (const seed of [1, 7, 42, 99, 2026]) {
    it(`seed ${seed}: Gross collected, Refunded and Net collected agree between CSV and screen, and no Paid row is left`, () => {
      const r = rng(seed);
      const d = build(Array.from({ length: 12 }, (_, i) => makeVisit(i, r, { collected: 0, refunded: 0 })));
      const m = statementMoneySummary(d.totals, partialRefundedCents(d), d.awaiting.length, refundPendingCents(d));
      const lines = statementCsvLines(d, 0, "v2");
      const hdr = (k: string) => Math.round(Number(lines.find((l) => l[0] === k)?.[1]) * 100);
      expect([hdr("Gross collected"), hdr("Refunded"), hdr("Net collected")]).toEqual([m.collectedCents, m.refundedCents, m.netCents]);
      expect(lines.some((l) => l[0] === "Paid")).toBe(false);
    });
  }
});
