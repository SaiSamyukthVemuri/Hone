import { describe, expect, it } from "vitest";

import { buildStatement } from "@/lib/finance/statement";
import { buildProfitAndLoss, changeBp } from "@/lib/practice-finance/profit-and-loss";
import { monthRevenueFromStatement, type MonthRevenue } from "@/lib/practice-finance/revenue";

import { bucket, expense, statement } from "./fixtures";

const rev = (month: string, over: Partial<MonthRevenue> = {}): MonthRevenue => ({
  month, grossCollectedCents: 1000000, refundsCents: 20000, netCollectedCents: 980000, waivedCents: 0, unresolvedCount: 0,
  taxCollectedCents: null, visits: 80, treatmentMinutes: 4000, byPractitioner: [], ...over,
});

describe("revenue from the Statement", () => {
  it("fully refunded card payments are not subtracted twice; partial refunds are subtracted once", () => {
    const b = bucket({ collected_card_session: 50000, collected_cash: 20000, refunded_card_session: 9000, refunded_partial: 3000 });
    const r = monthRevenueFromStatement({ month: "2026-11", statement: statement(b, 7), practitionerNames: { p1: "Chloe" }, visitMinutes: [60, 30] });
    expect(r.grossCollectedCents).toBe(79000); // 70000 kept + 9000 later refunded in full
    expect(r.refundsCents).toBe(12000);
    expect(r.netCollectedCents).toBe(67000); // equals collectedCents - partial
    expect(r.grossCollectedCents - r.refundsCents).toBe(r.netCollectedCents);
    expect(r.byPractitioner).toEqual([{ name: "Chloe", netCollectedCents: 67000 }]);
    expect(r.treatmentMinutes).toBe(90);
  });
  it("matches Hone's own Statement for cash, e-transfer, waiver and partial refund rows", () => {
    const s = buildStatement({
      studioCurrency: "cad",
      appointments: [{ id: "a1", practitionerId: "p1", startsAt: "2026-11-03T15:00:00Z" }, { id: "a2", practitionerId: "p1", startsAt: "2026-11-04T15:00:00Z" }],
      cardRows: [],
      settlementRows: [
        { appointmentId: "a1", method: "paid_cash", amountCents: 12000, currency: "cad" },
        { appointmentId: "a1", method: "partial_refund", amountCents: 2000, currency: "cad" },
        { appointmentId: "a2", method: "paid_e_transfer", amountCents: 9000, currency: "cad" },
        { appointmentId: "a2", method: "waived", amountCents: 1500, currency: "cad" },
      ] as never,
      legacyFeeRows: [],
    });
    const r = monthRevenueFromStatement({ month: "2026-11", statement: s, practitionerNames: {}, visitMinutes: [null] });
    expect(s.all.collectedCents).toBe(21000);
    expect(r.netCollectedCents).toBe(19000);
    expect(r.waivedCents).toBe(1500);
    expect(r.treatmentMinutes).toBeNull();
  });
});

describe("profit and loss", () => {
  const expenses = [
    expense({ incurredOn: "2026-10-05", categoryKey: "rent", totalCents: 180000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-10-09", categoryKey: "probes", totalCents: 11300, taxCents: 1300 }),
    expense({ incurredOn: "2026-10-12", categoryKey: "machines", totalCents: 452000, taxCents: 52000 }),
    expense({ incurredOn: "2026-10-20", categoryKey: "processing_fees", totalCents: 29000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-10-21", categoryKey: "probes", totalCents: 99999, taxCents: 0, taxRecoverable: false, voidedAt: "2026-10-22T00:00:00Z" }),
    expense({ incurredOn: "2026-10-22", categoryKey: "probes", totalCents: 5000, taxCents: 0, taxRecoverable: false, currency: "USD" }),
    expense({ incurredOn: "2026-11-02", categoryKey: "rent", totalCents: 180000, taxCents: 0, taxRecoverable: false }),
  ];
  const pnl = buildProfitAndLoss({ currency: "cad", fromMonth: "2026-10", toMonth: "2026-11", revenue: [rev("2026-10"), rev("2026-11"), rev("2026-12")], expenses });

  it("counts operating costs, keeps equipment and fees on their own lines, and ignores voided and other-currency expenses", () => {
    const oct = pnl.months[0]!;
    expect(oct.operating).toEqual([
      { key: "probes", label: "Probes and needles", cents: 10000 },
      { key: "rent", label: "Studio rent", cents: 180000 },
    ]);
    expect(oct.operatingTotalCents).toBe(190000);
    expect(oct.processingFeesCents).toBe(29000);
    expect(oct.equipmentCents).toBe(400000);
    expect(oct.taxPaidOnPurchasesCents).toBe(53300);
    expect(oct.estimatedProfitCents).toBe(980000 - 190000 - 29000);
    expect(oct.marginBp).toBe(Math.round(((980000 - 219000) * 10000) / 980000));
    expect(oct.revenueIncludesTax).toBe(true);
  });
  it("the total column is the sum of its months, and months outside the range are left out", () => {
    expect(pnl.months.map((m) => m.month)).toEqual(["2026-10", "2026-11"]);
    const sum = (f: (c: (typeof pnl.months)[number]) => number) => pnl.months.reduce((a, c) => a + f(c), 0);
    expect(pnl.total.netRevenueCents).toBe(sum((c) => c.netRevenueCents));
    expect(pnl.total.operatingTotalCents).toBe(sum((c) => c.operatingTotalCents));
    expect(pnl.total.estimatedProfitCents).toBe(sum((c) => c.estimatedProfitCents));
  });
  it("subtracts tax collected only when every month reports it", () => {
    const known = buildProfitAndLoss({ currency: "CAD", fromMonth: "2026-10", toMonth: "2026-10", revenue: [rev("2026-10", { taxCollectedCents: 112743 })], expenses: [] });
    expect(known.total.netRevenueCents).toBe(980000 - 112743);
    expect(known.total.revenueIncludesTax).toBe(false);
    const partial = buildProfitAndLoss({ currency: "CAD", fromMonth: "2026-10", toMonth: "2026-11", revenue: [rev("2026-10", { taxCollectedCents: 5 }), rev("2026-11")], expenses: [] });
    expect(partial.total.revenueIncludesTax).toBe(true);
    expect(partial.total.netRevenueCents).toBe(1960000);
  });
  it("handles a year boundary and an empty month", () => {
    const p = buildProfitAndLoss({ currency: "CAD", fromMonth: "2026-12", toMonth: "2027-01", revenue: [], expenses: [] });
    expect(p.months.map((m) => m.month)).toEqual(["2026-12", "2027-01"]);
    expect(p.total.marginBp).toBeNull();
  });
  it("change is null against zero", () => {
    expect(changeBp(100, 0)).toBeNull();
    expect(changeBp(110, 100)).toBe(1000);
  });
});
