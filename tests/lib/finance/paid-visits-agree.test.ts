import { describe, expect, it } from "vitest";

import { buildOverview as analytics, type OverviewInput } from "@/lib/business-analytics/overview-model";
import { resolvePeriod } from "@/lib/business-analytics/period";
import { buildStatement, type StatementCardRow, type StatementSettlementRow } from "@/lib/finance/statement";
import { buildOverview as books } from "@/lib/practice-finance/overview";
import { revenueMonthFromStatement } from "@/lib/practice-finance/revenue";

const PERIOD = (() => { const r = resolvePeriod({ kind: "custom", today: "2026-11-30", from: "2026-11-01", to: "2026-11-30" }); if (!r.ok) throw new Error(r.error); return r.period; })();
type Rows = { cards?: StatementCardRow[]; settled?: StatementSettlementRow[] };

const settle = (appointmentId: string, method: string, amountCents: number, over: Partial<StatementSettlementRow> = {}): StatementSettlementRow => ({ appointmentId, method, amountCents, currency: "cad", ...over });
const card = (appointmentId: string, chargeReason: string, amountCents: number, refunded = false): StatementCardRow => ({
  appointmentId, chargeReason, status: "succeeded", amountCents, currency: "cad", stripeLivemode: true,
  refundStatus: refunded ? "succeeded" : null, refundAmountCents: refunded ? amountCents : null, providerRefundStatus: refunded ? "succeeded" : null,
  stripeRefundId: refunded ? "re_1" : null, cumulativeFullRefundVerified: refunded,
});

function counted({ cards = [], settled = [] }: Rows) {
  const ids = [...new Set([...cards, ...settled].map((r) => r.appointmentId!))];
  const startsAt = (i: number) => `2026-11-${String(i + 2).padStart(2, "0")}T15:00:00Z`;
  const statement = buildStatement({ studioCurrency: "cad", appointments: ids.map((id, i) => ({ id, practitionerId: "p1", startsAt: startsAt(i) })), cardRows: cards, settlementRows: settled, legacyFeeRows: [] });
  const r = revenueMonthFromStatement({ month: "2026-11", statement, timezone: "America/Toronto", practitionerNames: {}, visitMinutes: {} });
  const b = books({ currency: "CAD", period: { start: "2026-11-01", end: "2026-11-30" }, revenue: { months: [r.month], entries: r.entries }, expenses: [], trendMonths: [] });
  if (!b.ok) throw new Error("books unavailable");

  const appointments = ids.map((id, i) => ({ id, clientId: `client-${id}`, startsAt: startsAt(i), status: "completed", practitionerId: "p1", serviceId: null, durationMinutes: 60 }));
  const w = { ok: true as const, value: { appointments, money: { ok: true as const, value: { cardRows: cards, settlementRows: settled, legacyFeeRows: [] } } } };
  const a = analytics({ timezone: "America/Toronto", currency: "cad", nowIso: "2026-11-30T20:00:00Z", period: PERIOD, filter: { kind: "all" }, current: w, comparison: w, history: { ok: true, value: { appointments: [] } },
    followThrough: { ok: true, value: { past: [], future: [] } }, practitioners: [], classesRead: [] } as unknown as OverviewInput).averagePaid;
  if (!a.available) throw new Error("analytics unavailable");
  return { books: [b.visits, b.averageVisitCents], analytics: [a.value.denominatorVisits, a.value.averageCents.known ? a.value.averageCents.value : null], collected: b.current.netRevenueCents };
}

const paid = settle("paid", "paid_cash", 10000);
const oneAt100 = { books: [1, 10000], analytics: [1, 10000] };

describe("Books and Analytics count the same paid visits", () => {
  it("one visit paid $100 and one waived at $80: 1 paid visit, $100 on average", () => {
    expect(counted({ settled: [paid, settle("w", "waived", 8000)] })).toEqual({ ...oneAt100, collected: 10000 });
  });

  it.each<[string, Rows]>([
    ["on the card", { cards: [card("r", "session_payment", 8000, true)] }],
    ["in cash", { settled: [settle("r", "paid_cash", 8000), settle("r", "partial_refund", 8000, { refundOf: "treatment" })] }],
  ])("a visit refunded in full %s is not a paid visit", (_, rows) => {
    expect(counted({ cards: rows.cards, settled: [paid, ...(rows.settled ?? [])] })).toEqual({ ...oneAt100, collected: 10000 });
  });

  it("a visit refunded or waived in part counts at the money kept", () => {
    const settled = [paid, settle("p", "paid_cash", 8000), settle("p", "partial_refund", 2000, { refundOf: "treatment" }), settle("m", "paid_cash", 5000), settle("m", "waived", 3000)];
    expect(counted({ settled })).toEqual({ books: [3, 7000], analytics: [3, 7000], collected: 21000 });
  });

  it.each<[string, Rows]>([
    ["waived", { settled: [settle("f", "waived", 8000)] }],
    ["refunded in full", { cards: [card("f", "session_payment", 8000, true)] }],
  ])("a fee kept beside a treatment that was %s is money, not a paid visit", (_, rows) => {
    expect(counted({ cards: [card("f", "late_cancellation_fee", 2500), ...(rows.cards ?? [])], settled: [paid, ...(rows.settled ?? [])] })).toEqual({ ...oneAt100, collected: 12500 });
  });

  it("only waived visits: no paid visit and no average, never $0", () => {
    expect(counted({ settled: [settle("w", "waived", 8000)] })).toEqual({ books: [0, null], analytics: [0, null], collected: 0 });
  });
});
