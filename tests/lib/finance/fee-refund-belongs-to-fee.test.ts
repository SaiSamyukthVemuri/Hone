import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildOverview as analytics, type OverviewInput } from "@/lib/business-analytics/overview-model";
import { resolvePeriod } from "@/lib/business-analytics/period";
import { buildStatement, type StatementSettlementRow } from "@/lib/finance/statement";
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { buildOverview as books } from "@/lib/practice-finance/overview";
import { readTaxEvidence } from "@/lib/practice-finance/repository";
import { revenueMonthFromStatement } from "@/lib/practice-finance/revenue";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>) {
  return { from(t: string) {
    const q: Row = {};
    const self = () => q;
    Object.assign(q, { select: self, eq: self, is: self, not: self, in: self, order: self, range: self, limit: self, then: (res: (v: unknown) => unknown) => res({ data: tables[t] ?? [], error: null }) });
    return q;
  } } as never;
}
const charge = (id: string, reason: string, cents: number, over: Row = {}): Row => ({ id, charge_reason: reason, status: "succeeded", amount_cents: cents, currency: "cad", refund_status: null, refund_amount_cents: null,
  stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: A, session_id: null, tax_settings_id: null, tax_cents: null, ...over });
const treatment = charge("treat", "session_payment", 5000, { tax_settings_id: "tax", tax_cents: 575 });
const fee = (over: Row = {}) => charge("fee", "late_cancellation_fee", 10000, over);
const refund = (of: string, cents: number, over: Row = {}): Row => ({ id: `r-${of}-${cents}`, appointment_id: A, attempt_id: of, external_payment_id: null, amount_cents: cents, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal", reversed_tax_cents: null, ...over });

const PERIOD = (() => { const r = resolvePeriod({ kind: "custom", today: "2026-11-30", from: "2026-11-01", to: "2026-11-30" }); if (!r.ok) throw new Error(r.error); return r.period; })();

async function figures(tables: Record<string, Row[]>, change: (rows: StatementSettlementRow[]) => StatementSettlementRow[] = (r) => r) {
  const m = await readMoneyForAppointments(fake(tables), STUDIO, [A]);
  if (!m.ok) throw new Error("read failed");
  const settlementRows = change(m.settlementRows) as typeof m.settlementRows;
  const statement = buildStatement({ studioCurrency: "cad", appointments: [{ id: A, practitionerId: "p1", startsAt: "2026-11-05T15:00:00Z" }], cardRows: m.cardRows, settlementRows, legacyFeeRows: [] });
  const r = revenueMonthFromStatement({ month: "2026-11", statement, timezone: "America/Toronto", practitionerNames: {}, visitMinutes: { [A]: 60 }, taxEvidence: await readTaxEvidence(fake(tables), STUDIO, [A]) });
  const b = books({ currency: "CAD", period: { start: "2026-11-01", end: "2026-11-30" }, revenue: { months: [r.month], entries: r.entries }, expenses: [], trendMonths: [] });
  if (!b.ok) throw new Error("books unavailable");

  const appointments = [{ id: A, clientId: "client-a", startsAt: "2026-11-05T15:00:00Z", status: "completed", practitionerId: "p1", serviceId: null, durationMinutes: 60 }];
  const w = { ok: true as const, value: { appointments, money: { ok: true as const, value: { cardRows: m.cardRows, settlementRows, legacyFeeRows: [] } } } };
  const a = analytics({ timezone: "America/Toronto", currency: "cad", nowIso: "2026-11-30T20:00:00Z", period: PERIOD, filter: { kind: "all" }, current: w, comparison: w, history: { ok: true, value: { appointments: [] } },
    followThrough: { ok: true, value: { past: [], future: [] } }, practitioners: [], classesRead: [] } as unknown as OverviewInput).averagePaid;
  if (!a.available) throw new Error("analytics unavailable");
  const [e] = r.entries;
  return { feeOnly: e.feeOnly, net: e.netCollectedCents, tax: e.taxCollectedCents, books: [b.visits, b.averageVisitCents], analytics: [a.value.denominatorVisits, a.value.numeratorCents] };
}

const both = (...refunds: Row[]) => ({ payment_charge_attempts: [treatment, fee()], payment_refunds: refunds });

describe("a $50 treatment and a $100 fee on one visit: a ledger refund belongs to the charge it refunds", () => {
  it("the fee refunded in full: the treatment is still a paid visit, with its own tax", async () => {
    expect(await figures(both(refund("fee", 10000)))).toEqual({ feeOnly: false, net: 5000, tax: 575, books: [1, 4425], analytics: [1, 5000] });
  });
  it("the fee refunded in part", async () => {
    expect(await figures(both(refund("fee", 6000)))).toEqual({ feeOnly: false, net: 9000, tax: 575, books: [1, 8425], analytics: [1, 9000] });
  });
  it("the treatment refunded in full with the fee kept: fee only, not a paid visit", async () => {
    expect(await figures(both(refund("treat", 5000)))).toEqual({ feeOnly: true, net: 10000, tax: 0, books: [0, null], analytics: [0, 0] });
  });
  it("both refunded in full: nothing kept, no paid visit", async () => {
    expect(await figures(both(refund("fee", 10000), refund("treat", 5000)))).toEqual({ feeOnly: true, net: 0, tax: 0, books: [0, null], analytics: [0, 0] });
  });
  it("the fee refunded in two parts in two months: both parts stay with the visit and the fee", async () => {
    const parts = [refund("fee", 4000, { confirmed_at: "2026-11-20T15:00:00Z" }), refund("fee", 6000, { confirmed_at: "2026-12-03T15:00:00Z" })];
    expect(await figures(both(...parts))).toEqual({ feeOnly: false, net: 5000, tax: 575, books: [1, 4425], analytics: [1, 5000] });
  });
  it("part of each refunded: the treatment's tax comes from its own refund", async () => {
    expect(await figures(both(refund("fee", 6000), refund("treat", 2000, { reversed_tax_cents: 230 })))).toEqual({ feeOnly: false, net: 7000, tax: 345, books: [1, 6655], analytics: [1, 7000] });
  });
  it("a fee refund the ledger holds only in part and the charge holds in full", async () => {
    const tables = { payment_charge_attempts: [treatment, fee({ refund_status: "succeeded", refund_amount_cents: 10000 })], payment_refunds: [refund("fee", 4000)] };
    expect(await figures(tables)).toEqual({ feeOnly: false, net: 5000, tax: 575, books: [1, 4425], analytics: [1, 5000] });
  });
  it("a cash treatment beside a refunded fee: the refund is the fee's", async () => {
    const tables = { payment_charge_attempts: [fee()], visit_external_payments: [{ id: "x", appointment_id: A, method: "paid_cash", amount_cents: 5000, currency: "cad", state: "confirmed" }], payment_refunds: [refund("fee", 10000)] };
    expect(await figures(tables)).toMatchObject({ feeOnly: false, net: 5000, books: [1, 5000], analytics: [1, 5000] });
  });
  it("a waived treatment beside a kept fee, and a refunded treatment without a fee, are not paid visits (HON-101)", async () => {
    const waived = { payment_charge_attempts: [fee()], appointment_settlements: [{ id: "s", appointment_id: A, method: "waived", amount_cents: 5000, currency: "cad", quoted_amount_cents: 5000 }] };
    expect(await figures(waived)).toMatchObject({ feeOnly: true, net: 10000, books: [0, null], analytics: [0, 0] });
    const alone = await figures({ payment_charge_attempts: [treatment], payment_refunds: [refund("treat", 5000)] });
    expect([alone.feeOnly, alone.books[0], alone.analytics[0]]).toEqual([false, 0, 0]);
  });
  it("a refund with no known charge stays a visit, as before, and its tax is as before", async () => {
    const unknown = (rows: StatementSettlementRow[]) => rows.map((r) => ({ ...r, refundOf: undefined }));
    expect(await figures(both(refund("treat", 5000)), unknown)).toEqual({ feeOnly: false, net: 10000, tax: 0, books: [1, 10000], analytics: [1, 10000] });
  });
});
