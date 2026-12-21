import { describe, expect, it } from "vitest";

import { buildStatement, type StatementCardRow } from "@/lib/finance/statement";
import { quickbooksRows } from "@/lib/finance/quickbooks-export";
import { BOTTOM_LINE_LABEL, buildProfitAndLoss, changeBp } from "@/lib/practice-finance/profit-and-loss";
import { previousPeriod, sameLastYear } from "@/lib/practice-finance/period";
import { revenueForPeriod, revenueMonthFromStatement, sumEntries, unavailableMonth, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { NO_TAX_EVIDENCE } from "@/lib/practice-finance/tax";
import { columnLabel } from "@/lib/practice-finance/format";

import { expense } from "./fixtures";

const TZ = "America/Toronto";
const card = (appointmentId: string, amountCents: number, refund: "none" | "full" = "none"): StatementCardRow => ({
  appointmentId, chargeReason: "session_payment", status: "succeeded", amountCents, currency: "cad",
  refundStatus: refund === "full" ? "succeeded" : null, refundAmountCents: refund === "full" ? amountCents : null,
  providerRefundStatus: refund === "full" ? "succeeded" : null, stripeRefundId: refund === "full" ? "re_1" : null,
  cumulativeFullRefundVerified: refund === "full", stripeLivemode: true,
});

function entry(date: string, net: number, over: Partial<RevenueEntry> = {}): RevenueEntry {
  return { date, practitioner: "Avery", grossCollectedCents: net, refundsCents: 0, netCollectedCents: net, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: null, ...over };
}
function book(entries: RevenueEntry[], months: string[]): RevenueBook {
  return { entries, months: months.map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) };
}

describe("revenue from Hone's Statement, per visit date", () => {
  const statement = buildStatement({
    studioCurrency: "cad",
    appointments: [
      { id: "a1", practitionerId: "p1", startsAt: "2026-03-03T15:00:00Z" },
      { id: "a2", practitionerId: "p1", startsAt: "2026-03-14T15:00:00Z" },
      { id: "a3", practitionerId: "p2", startsAt: "2026-03-20T15:00:00Z" },
      { id: "a4", practitionerId: "p2", startsAt: "2026-04-01T03:30:00Z" },
    ],
    cardRows: [card("a1", 11300), card("a2", 7500, "full")],
    settlementRows: [
      { appointmentId: "a3", method: "paid_cash", amountCents: 12000, currency: "cad" },
      { appointmentId: "a3", method: "partial_refund", amountCents: 2000, currency: "cad" },
      { appointmentId: "a4", method: "paid_e_transfer", amountCents: 9000, currency: "cad" },
      { appointmentId: "a4", method: "waived", amountCents: 1500, currency: "cad" },
    ] as never,
    legacyFeeRows: [],
  });
  const r = revenueMonthFromStatement({ month: "2026-03", statement, timezone: TZ, practitionerNames: { p1: "Avery", p2: "Jordan" }, visitMinutes: { a1: 45, a2: 30, a3: 60, a4: 30 } });

  it("splits card, full refund, cash with partial refund and e-transfer with waiver into dated entries that reconcile with the Statement", () => {
    expect(r.month.status).toBe("exact");
    expect(r.entries.map((e) => [e.date, e.grossCollectedCents, e.refundsCents, e.netCollectedCents])).toEqual([
      ["2026-03-03", 11300, 0, 11300],
      ["2026-03-14", 7500, 7500, 0],
      ["2026-03-20", 12000, 2000, 10000],
      ["2026-03-31", 9000, 0, 9000],
    ]);
    expect(r.month.totals).toMatchObject({ grossCollectedCents: 39800, refundsCents: 9500, netCollectedCents: 30300, waivedCents: 1500 });
    expect(statement.all.collectedCents - statement.all.kinds.refunded_partial.cents).toBe(30300);
  });
  it("agrees per day with Hone's QuickBooks payment rows built from the same Statement", () => {
    const visitsInfo = new Map(statement.visits.map((v, i) => [v.appointmentId, { localDate: r.entries[i]!.date, clientName: "C", serviceName: null as string | null }]));
    const rows = quickbooksRows(statement, visitsInfo);
    for (const e of r.entries) {
      const day = rows.filter((x) => x.localDate === e.date);
      expect(day.filter((x) => x.cents > 0).reduce((a, x) => a + x.cents, 0)).toBe(e.grossCollectedCents);
      expect(day.filter((x) => x.cents < 0).reduce((a, x) => a - x.cents, 0)).toBe(e.refundsCents);
    }
  });
  it("dates a visit by the studio's own clock (04:00 UTC on Apr 1 is Mar 31 in Toronto)", () => {
    expect(r.entries[3]!.date).toBe("2026-03-31");
  });
  it("falls back to whole-month figures when the visits don't add up to the Statement", () => {
    const broken = { ...statement, reconciliation: { ...statement.reconciliation, rowsWithoutAppointment: 1 } };
    const m = revenueMonthFromStatement({ month: "2026-03", statement: broken, timezone: TZ, practitionerNames: {}, visitMinutes: {} });
    expect(m.month.status).toBe("month_only");
    expect(m.entries).toEqual([]);
    expect(m.month.totals?.taxCollectedCents).toBeNull();
  });
});

describe("issue 1: partial periods use the same dates for revenue and expenses", () => {
  const rb = book([
    entry("2026-03-14", 10000), entry("2026-03-15", 20000), entry("2026-04-10", 40000), entry("2026-05-10", 8000), entry("2026-05-11", 99999),
  ], ["2026-03", "2026-04", "2026-05"]);
  const exp = [
    expense({ incurredOn: "2026-03-14", categoryKey: "rent", totalCents: 5000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-03-15", categoryKey: "rent", totalCents: 7000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-05-11", categoryKey: "rent", totalCents: 9000, taxCents: 0, taxRecoverable: false }),
  ];
  const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-03-15", end: "2026-05-10" }, revenue: rb, expenses: exp });

  it("counts only visits and receipts inside the exact dates", () => {
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.total.grossCollectedCents).toBe(68000);
    expect(p.total.operatingTotalCents).toBe(7000);
    expect(p.columns.map((c) => [columnLabel(c), c.grossCollectedCents, c.operatingTotalCents])).toEqual([
      ["Mar 15 to 31, 2026", 20000, 7000],
      ["Apr 2026", 40000, 0],
      ["May 1 to 10, 2026", 8000, 0],
    ]);
  });
  it("the total equals the sum of its columns", () => {
    if (!p.ok) throw new Error("refused");
    const q = p;
    const sum = (f: (c: (typeof q.columns)[number]) => number) => q.columns.reduce((a, c) => a + f(c), 0);
    expect(q.total.netRevenueCents).toBe(sum((c) => c.netRevenueCents));
    expect(q.total.bottomLineCents).toBe(sum((c) => c.bottomLineCents));
  });
  it("refuses a partial month when that month only has whole-month figures, and allows the whole month", () => {
    const mixed: RevenueBook = { entries: [], months: [{ month: "2026-03", status: "month_only", totals: sumEntries([entry("2026-03-02", 5000)]) }] };
    expect(revenueForPeriod(mixed, { start: "2026-03-15", end: "2026-03-31" })).toEqual({ ok: false, reason: "partial_month_unsupported", months: ["2026-03"] });
    const whole = revenueForPeriod(mixed, { start: "2026-03-01", end: "2026-03-31" });
    expect(whole.ok && whole.totals.netCollectedCents).toBe(5000);
  });
  it("refuses a period that reaches a month whose revenue couldn't be read or wasn't loaded", () => {
    const gap: RevenueBook = { entries: [], months: [unavailableMonth("2026-03")] };
    expect(buildProfitAndLoss({ currency: "CAD", period: { start: "2026-03-01", end: "2026-03-31" }, revenue: gap, expenses: [] })).toMatchObject({ ok: false, reason: "revenue_unavailable", months: ["2026-03"] });
    expect(buildProfitAndLoss({ currency: "CAD", period: { start: "2026-06-01", end: "2026-06-05" }, revenue: rb, expenses: [] })).toMatchObject({ ok: false, reason: "revenue_unavailable", months: ["2026-06"] });
  });
});

describe("issue 3: tax is never invented", () => {
  const exp = [expense({ incurredOn: "2026-10-05", categoryKey: "rent", totalCents: 50000, taxCents: 0, taxRecoverable: false })];
  it("without recorded tax the bottom line is a tax-inclusive cash surplus and nothing is subtracted", () => {
    const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-10-01", end: "2026-10-31" }, revenue: book([entry("2026-10-02", 113000)], ["2026-10"]), expenses: exp });
    expect(p.ok && p.total.bottomLineKind).toBe("cash_surplus_tax_inclusive");
    expect(p.ok && p.total.netRevenueCents).toBe(113000);
    expect(p.ok && p.total.bottomLineCents).toBe(63000);
    expect(BOTTOM_LINE_LABEL.cash_surplus_tax_inclusive).toMatch(/including any sales tax/);
  });
  it("with tax recorded on every visit it subtracts exactly the recorded tax and reports operating profit", () => {
    const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-10-01", end: "2026-10-31" }, revenue: book([entry("2026-10-02", 113000, { taxCollectedCents: 13000 })], ["2026-10"]), expenses: exp });
    expect(p.ok && p.total.bottomLineKind).toBe("estimated_operating_profit");
    expect(p.ok && p.total.netRevenueCents).toBe(100000);
    expect(p.ok && p.total.bottomLineCents).toBe(50000);
  });
  it("one visit without recorded tax makes the whole period tax-inclusive", () => {
    const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-10-01", end: "2026-10-31" }, revenue: book([entry("2026-10-02", 113000, { taxCollectedCents: 13000 }), entry("2026-10-03", 5000)], ["2026-10"]), expenses: [] });
    expect(p.ok && p.total.taxCollectedCents).toBeNull();
    expect(p.ok && p.total.netRevenueCents).toBe(118000);
  });
  it("the Statement adapter only fills tax from evidence that covers the visit", () => {
    const s = buildStatement({ studioCurrency: "cad", appointments: [{ id: "x", practitionerId: null, startsAt: "2026-10-02T15:00:00Z" }], cardRows: [card("x", 11300)], settlementRows: [], legacyFeeRows: [] });
    const known = revenueMonthFromStatement({ month: "2026-10", statement: s, timezone: TZ, practitionerNames: {}, visitMinutes: {}, taxEvidence: new Map([["x", { ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300 }]]) });
    expect(known.entries[0]!.taxCollectedCents).toBe(1300);
    const short = revenueMonthFromStatement({ month: "2026-10", statement: s, timezone: TZ, practitionerNames: {}, visitMinutes: {}, taxEvidence: new Map([["x", { ...NO_TAX_EVIDENCE, taxedAmountCents: 10000, taxCents: 1300 }]]) });
    expect(short.entries[0]!.taxCollectedCents).toBeNull();
  });
});

describe("issue 5: comparisons, equipment, recoverable tax, refunds, mixed methods", () => {
  it("compares a partial period with the same number of days just before it, across a year end", () => {
    expect(previousPeriod({ start: "2026-01-01", end: "2026-01-15" })).toEqual({ start: "2025-12-17", end: "2025-12-31" });
    expect(previousPeriod({ start: "2026-01-01", end: "2026-03-31" })).toEqual({ start: "2025-10-01", end: "2025-12-31" });
    expect(sameLastYear({ start: "2026-12-15", end: "2027-01-10" })).toEqual({ start: "2025-12-15", end: "2026-01-10" });
    expect(sameLastYear({ start: "2028-02-01", end: "2028-02-29" })).toEqual({ start: "2027-02-01", end: "2027-02-28" });
  });
  it("a cross-year custom period has a column for each side of the new year", () => {
    const rb = book([entry("2025-12-20", 1000), entry("2026-01-05", 2000)], ["2025-12", "2026-01"]);
    const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2025-12-15", end: "2026-01-10" }, revenue: rb, expenses: [] });
    expect(p.ok && p.columns.map((c) => [columnLabel(c), c.grossCollectedCents])).toEqual([["Dec 15 to 31, 2025", 1000], ["Jan 1 to 10, 2026", 2000]]);
  });
  it("keeps equipment, recoverable tax, processing fees, voided and foreign-currency expenses on their own lines", () => {
    const exp = [
      expense({ incurredOn: "2026-10-09", categoryKey: "probes", totalCents: 11300, taxCents: 1300 }),
      expense({ incurredOn: "2026-10-12", categoryKey: "machines", totalCents: 452000, taxCents: 52000 }),
      expense({ incurredOn: "2026-10-20", categoryKey: "processing_fees", totalCents: 29000, taxCents: 0, taxRecoverable: false }),
      expense({ incurredOn: "2026-10-21", categoryKey: "probes", totalCents: 99999, taxCents: 0, taxRecoverable: false, voidedAt: "2026-10-22T00:00:00Z" }),
      expense({ incurredOn: "2026-10-22", categoryKey: "probes", totalCents: 5000, taxCents: 0, taxRecoverable: false, currency: "USD" }),
      expense({ incurredOn: "2026-10-23", categoryKey: "utilities", totalCents: 11300, taxCents: 1300, businessUsePercent: 60 }),
    ];
    const p = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-10-01", end: "2026-10-31" }, revenue: book([entry("2026-10-02", 500000)], ["2026-10"]), expenses: exp });
    if (!p.ok) throw new Error("refused");
    expect(p.total.operating).toEqual([{ key: "probes", label: "Probes and needles", cents: 10000 }, { key: "utilities", label: "Utilities", cents: 6000 }]);
    expect(p.total.equipmentCents).toBe(400000);
    expect(p.total.processingFeesCents).toBe(29000);
    expect(p.total.taxPaidOnPurchasesCents).toBe(1300 + 52000 + 780);
    expect(p.total.bottomLineCents).toBe(500000 - 16000 - 29000);
  });
  it("change is null against zero", () => {
    expect(changeBp(100, 0)).toBeNull();
    expect(changeBp(110, 100)).toBe(1000);
  });
});
