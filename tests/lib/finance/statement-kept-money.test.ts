import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { buildOverview, type OverviewInput } from "@/lib/business-analytics/overview-model";
import { resolvePeriod } from "@/lib/business-analytics/period";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const ATT = "33333333-3333-4333-8333-333333333333";
function fake(tables: Record<string, unknown[]>) {
  return { from(t: string) {
    const q: Record<string, unknown> = {};
    const self = () => q;
    Object.assign(q, { select: self, eq: self, is: self, not: self, in: self, order: self, range: self, limit: self, then: (res: (v: unknown) => unknown) => res({ data: tables[t] ?? [], error: null }) });
    return q;
  } } as never;
}
const card = (extra: Record<string, unknown>) => ({ id: ATT, charge_reason: "session_payment", status: "succeeded", amount_cents: 10000, currency: "cad", refund_status: null, refund_amount_cents: null,
  stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: A, session_id: null, ...extra });
const base = { sessions: [], visit_bills: [{ appointment_id: A, total_cents: 10000, currency: "cad" }], visit_external_payments: [], payment_refunds: [], payment_refund_reviews: [],
  payment_charge_attempts: [], appointment_settlements: [], manual_fee_charge_attempts: [] };
const cash = (cents: number) => ({ appointment_id: A, state: "confirmed", method: "paid_cash", amount_cents: cents, currency: "cad" });
const split = (cents: number, over: Record<string, unknown> = {}) => ({ appointment_id: A, attempt_id: null, amount_cents: cents, currency: "cad", status: "succeeded", legacy: false, ...over });
const NOW = "2026-11-30T20:00:00Z";
const period = (() => { const r = resolvePeriod({ kind: "custom", today: "2026-11-30", from: "2026-11-01", to: "2026-11-30" }); if (!r.ok) throw new Error(r.error); return r.period; })();
async function keptFor(tables: Record<string, unknown[]>) {
  const m = await readMoneyForAppointments(fake({ ...base, ...tables }), STUDIO, [A]);
  if (!m.ok) throw new Error("read failed");
  const money = { cardRows: m.cardRows, settlementRows: m.settlementRows, legacyFeeRows: m.legacyFeeRows };
  const appointments = [{ id: A, clientId: "client-a", startsAt: "2026-11-05T15:00:00Z", status: "completed", practitionerId: "pr-1", serviceName: "Synthetic", scheduledMinutes: 60 }] as never;
  const w = { ok: true as const, value: { appointments, money: { ok: true as const, value: money } } };
  const input = { timezone: "America/Toronto", currency: "cad", nowIso: NOW, period, filter: { kind: "all" }, current: w, comparison: w, history: { ok: true, value: { appointments: [] } },
    followThrough: { ok: true, value: { past: [], future: [] } }, practitioners: [{ id: "pr-1", displayName: "Ada Example", active: true }], classesRead: [] } as unknown as OverviewInput;
  const f = buildOverview(input).averagePaid;
  if (!f.available) throw new Error("average paid unavailable");
  return f.value;
}
describe("kept money through the real money read", () => {
  it("a full card refund through split rows reads $0 kept, and the visit is left out of the average", async () => {
    const v = await keptFor({ payment_charge_attempts: [card({ visit_bill_id: "b1", refund_status: "succeeded", refund_amount_cents: 10000 })], payment_refunds: [split(10000, { attempt_id: ATT })] });
    expect(v.numeratorCents).toBe(0);
    expect(v.denominatorVisits).toBe(0);
    expect(v.averageCents).toEqual({ known: false, reason: "Every completed visit was waived or refunded in full." });
  });
  it("Insurance counter-case: $100 card paid BEFORE the bill and fully refunded the legacy way, then a $100 cash bill with $40 refunded: $60 kept", async () => {
    const v = await keptFor({ payment_charge_attempts: [card({ refund_status: "succeeded", refund_amount_cents: 10000 })], visit_external_payments: [cash(10000)], payment_refunds: [split(4000)] });
    expect(v.numeratorCents).toBe(6000);
  });
  it("a $100 bill with $40 waived and nothing paid is an unpaid visit at $0, not a waived one", async () => {
    const v = await keptFor({ appointment_settlements: [{ appointment_id: A, method: "waived", amount_cents: 4000, currency: "cad", quoted_amount_cents: 10000 }] });
    expect(v).toMatchObject({ denominatorVisits: 1, averageCents: { known: true, value: 0 } });
  });
  it("a full cash refund reads $0 kept, not $100", async () => {
    const v = await keptFor({ visit_external_payments: [cash(10000)], payment_refunds: [split(10000)] });
    expect(v.numeratorCents).toBe(0);
  });
  it("a $100 cash visit refunded $40 reads $60 kept", async () => {
    const v = await keptFor({ visit_external_payments: [cash(10000)], payment_refunds: [split(4000)] });
    expect(v.numeratorCents).toBe(6000);
  });
});
