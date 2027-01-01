import { describe, expect, it } from "vitest";

import { buildStatement } from "@/lib/finance/statement";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { buildOverview } from "@/lib/practice-finance/overview";
import { buildProfitability } from "@/lib/practice-finance/profitability";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { revenueForPeriod, revenueMonthFromStatement } from "@/lib/practice-finance/revenue";

import { expense } from "./fixtures";

const MARCH = { start: "2026-03-01", end: "2026-03-31" };
const at = (id: string, day: number) => ({ id, practitionerId: "p1", startsAt: `2026-03-${String(day).padStart(2, "0")}T15:00:00Z` });
const row = (appointmentId: string, method: string, amountCents: number) => ({ appointmentId, method, amountCents, currency: "cad" });
const card = (appointmentId: string, chargeReason: string, amountCents: number, refunded = false) => ({
  appointmentId, chargeReason, status: "succeeded", amountCents, currency: "cad", stripeLivemode: true,
  refundStatus: refunded ? "succeeded" : null, refundAmountCents: refunded ? amountCents : null, providerRefundStatus: refunded ? "succeeded" : null,
  stripeRefundId: refunded ? "re_1" : null, cumulativeFullRefundVerified: refunded,
});

function month(cardRows: ReturnType<typeof card>[], settlementRows: ReturnType<typeof row>[], minutes: Record<string, number | null> = {}) {
  const ids = [...new Set([...cardRows, ...settlementRows].map((r) => r.appointmentId))];
  const statement = buildStatement({ studioCurrency: "cad", appointments: ids.map((id, i) => at(id, i + 2)), cardRows, settlementRows, legacyFeeRows: [] });
  const r = revenueMonthFromStatement({ month: "2026-03", statement, timezone: "America/Toronto", practitionerNames: { p1: "Avery" }, visitMinutes: { ...Object.fromEntries(ids.map((id) => [id, 60])), ...minutes } });
  const revenue = { months: [r.month], entries: r.entries };
  const expenses = [expense({ incurredOn: "2026-03-02", categoryKey: "probes", totalCents: 1000, taxCents: 0, taxRecoverable: false }), expense({ incurredOn: "2026-03-02", categoryKey: "rent", totalCents: 9000, taxCents: 0, taxRecoverable: false })];
  const overview = buildOverview({ currency: "CAD", period: MARCH, revenue, expenses, trendMonths: [] });
  const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses });
  const rev = revenueForPeriod(revenue, MARCH);
  if (!overview.ok || !pnl.ok || !rev.ok) throw new Error("fixture");
  const profitability = buildProfitability({ period: MARCH, column: pnl.total, revenue: rev.totals, entries: rev.entries, expenses, currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments: [] }, sinceFirstEquipment: () => null });
  return { overview, profitability };
}

describe("a paid visit is one the studio kept money for", () => {
  it.each([
    ["waived", [], [row("other", "waived", 8000)]],
    ["refunded in full on the card", [card("other", "session_payment", 8000, true)], []],
    ["refunded in full in cash", [], [row("other", "paid_cash", 8000), row("other", "partial_refund", 8000)]],
  ] as const)("100 paid and a visit %s: 1 paid visit, 100 average, 100 an hour", (_, cards, rows) => {
    const { overview: o, profitability: p } = month([...cards], [row("paid", "paid_cash", 10000), ...rows]);
    expect([o.visits, o.averageVisitCents, o.revenuePerTreatmentHourCents]).toEqual([1, 10000, 10000]);
    expect(o.current.netRevenueCents).toBe(10000);
    expect(p.revenuePerTreatmentHour.value).toBe(10000);
    expect(p.profitPerBillableHour.value).toBe(0);
    expect(p.consumablesPerAppointment.value).toBe(1000);
    expect(p.breakEven.value).toMatchObject({ visitsActual: 1, visitsNeeded: 1, contributionPerVisitCents: 9000 });
    expect(p.byModality.value).toEqual([expect.objectContaining({ cents: 10000, visits: 1, minutes: 60 })]);
    expect(p.byPractitioner.value).toEqual([expect.objectContaining({ cents: 10000, visits: 1, minutes: 60 })]);
  });

  it("still counts a visit refunded or waived in part, at the money kept", () => {
    const { overview: o } = month([], [row("part", "paid_cash", 10000), row("part", "partial_refund", 4000), row("mixed", "paid_cash", 5000), row("mixed", "waived", 3000)]);
    expect([o.visits, o.averageVisitCents]).toEqual([2, 5500]);
  });

  it("a waived visit with no recorded time no longer hides the hourly figure", () => {
    expect(month([], [row("paid", "paid_cash", 10000), row("w", "waived", 8000)], { w: null }).overview.revenuePerTreatmentHourCents).toBe(10000);
  });

  it("only waived visits: no paid visits and no average, never $0", () => {
    const { overview: o, profitability: p } = month([], [row("w", "waived", 8000)]);
    expect([o.visits, o.averageVisitCents, o.revenuePerTreatmentHourCents]).toEqual([0, null, null]);
    expect(p.breakEven.unavailable).toBe("No paid visits in this period.");
  });

  it.each([
    ["waived", [], [row("fee", "waived", 8000)]],
    ["refunded in full", [card("fee", "session_payment", 8000, true)], []],
  ] as const)("a fee kept on a visit whose treatment was %s is a fee, not a paid visit", (_, cards, rows) => {
    const { overview: o } = month([card("fee", "late_cancellation_fee", 2500), ...cards], [row("paid", "paid_cash", 10000), ...rows]);
    expect([o.visits, o.averageVisitCents]).toEqual([1, 10000]);
    expect(o.current.netRevenueCents).toBe(12500);
    expect(o.income.map((x) => [x.key, x.cents])).toEqual([["hone_statements", 10000], ["hone_fees", 2500]]);
  });
});
