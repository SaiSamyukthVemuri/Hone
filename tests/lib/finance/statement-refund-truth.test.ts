import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const ATT = "33333333-3333-4333-8333-333333333333";
function fake(tables: Record<string, unknown[]>, failing: string | null = null, beforeRead?: (table: string) => Promise<void> | undefined) {
  return { from(t: string) {
    const q: Record<string, unknown> = {};
    const self = () => q;
    Object.assign(q, { select: self, eq: self, is: self, not: self, in: self, order: self, range: self, limit: self,
      then: (res: (v: unknown) => unknown) => Promise.resolve(beforeRead?.(t)).then(() => res({ data: failing === t ? null : tables[t] ?? [], error: failing === t ? { code: "x" } : null })) });
    return q;
  } } as never;
}
const card = (extra: Record<string, unknown>) => ({ id: ATT, charge_reason: "session_payment", status: "succeeded", amount_cents: 10000, currency: "cad", refund_status: null, refund_amount_cents: null,
  stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: A, session_id: null, ...extra });
const tables = (cardExtra: Record<string, unknown>, refunds: unknown[], reviews: unknown[] = []) => ({
  sessions: [], visit_bills: [{ appointment_id: A, total_cents: 10000, currency: "cad" }], visit_external_payments: [],
  payment_refunds: refunds, payment_refund_reviews: reviews, payment_charge_attempts: [card(cardExtra)], appointment_settlements: [], manual_fee_charge_attempts: [],
});
const moneyOf = (r: Awaited<ReturnType<typeof readMoneyForAppointments>>) => (r.ok ? r.settlementRows.filter((s) => s.method === "partial_refund" || s.method === "refund_in_flight").map((s) => [s.method, s.amountCents]) : null);
describe("the statement read of a billed card payment refunded in two places", () => {
  it("$40 here, then the owner refunds the rest in the dashboard (attempt succeeded/100): a second line for the $60, so returned is $100 not $40", async () => {
    const r = await readMoneyForAppointments(fake(tables({ refund_status: "succeeded", refund_amount_cents: 10000 }, [{ appointment_id: A, attempt_id: ATT, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false }])), STUDIO, [A]);
    expect(moneyOf(r)).toEqual([["partial_refund", 4000], ["partial_refund", 6000]]);
    expect(r.ok && r.cardRows[0]).toMatchObject({ refundStatus: null, refundAmountCents: null });
  });
  it("no dashboard refund: only the split row (nothing added)", async () => {
    const r = await readMoneyForAppointments(fake(tables({}, [{ appointment_id: A, attempt_id: ATT, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false }])), STUDIO, [A]);
    expect(moneyOf(r)).toEqual([["partial_refund", 4000]]);
  });
  it("an open review is a refund in flight: the visit's figure is unresolved, never paid", async () => {
    const r = await readMoneyForAppointments(fake(tables({}, [], [{ appointment_id: A, amount_cents: 3000, currency: "cad" }])), STUDIO, [A]);
    expect(moneyOf(r)).toEqual([["refund_in_flight", 3000]]);
  });
  it("starts appointment ledger reads while session IDs are pending and waits for both", async () => {
    const started = new Set<string>();
    let releaseSessions!: () => void;
    const sessions = new Promise<void>((resolve) => { releaseSessions = resolve; });
    const data = {
      ...tables({ appointment_id: null, session_id: "session-1" }, []),
      sessions: [{ id: "session-1", appointment_id: A }],
    };
    const result = readMoneyForAppointments(fake(data, null, (table) => {
      started.add(table);
      return table === "sessions" ? sessions : undefined;
    }), STUDIO, [A]);
    try {
      await vi.waitFor(() => expect(started.has("sessions")).toBe(true));
      for (const table of ["visit_bills", "visit_external_payments", "payment_refunds", "payment_refund_reviews"]) {
        expect(started.has(table)).toBe(true);
      }
      expect(started.has("payment_charge_attempts")).toBe(false);
    } finally {
      releaseSessions();
    }
    const read = await result;
    expect(read.ok && read.cardRows.map((row) => row.appointmentId)).toEqual([A]);
    expect(read.ok && read.settlementRows).toContainEqual(expect.objectContaining({
      appointmentId: A,
      method: "bill_total",
      quotedAmountCents: 10000,
    }));
  });

  it("does not start payment attempts after a failed session lookup", async () => {
    const started = new Set<string>();
    const read = await readMoneyForAppointments(fake(tables({}, []), "sessions", (table) => {
      started.add(table);
      return undefined;
    }), STUDIO, [A]);
    expect(read).toEqual({ ok: false });
    expect(started.has("payment_charge_attempts")).toBe(false);
  });

  it("a failed read of the reviews fails the whole read", async () => {
    expect((await readMoneyForAppointments(fake(tables({}, []), "payment_refund_reviews"), STUDIO, [A])).ok).toBe(false);
  });
  it("a refund of a test-mode card payment contributes nothing: no refund line, no pending line, no review line, no gap line", async () => {
    for (const mode of [false, null]) {
      const r = await readMoneyForAppointments(fake(tables({ stripe_livemode: mode, refund_status: "succeeded", refund_amount_cents: 10000 },
        [{ appointment_id: A, attempt_id: ATT, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" },
         { appointment_id: A, attempt_id: ATT, amount_cents: 1000, currency: "cad", status: "pending_stripe", legacy: false, kind: "payment_reversal" }],
        [{ appointment_id: A, attempt_id: ATT, amount_cents: 3000, currency: "cad" }])), STUDIO, [A]);
      expect(moneyOf(r), String(mode)).toEqual([]);
    }
  });
  it("control: the same rows on a LIVE card payment do appear", async () => {
    const r = await readMoneyForAppointments(fake(tables({ stripe_livemode: true }, [{ appointment_id: A, attempt_id: ATT, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" }])), STUDIO, [A]);
    expect(moneyOf(r)).toEqual([["partial_refund", 4000]]);
  });
  it("a succeeded price reduction on a test-mode card does not reduce the bill total; on a live card it does", async () => {
    const reduction = [{ appointment_id: A, attempt_id: ATT, amount_cents: 3000, currency: "cad", status: "succeeded", legacy: false, kind: "price_reduction" }];
    const reducedOf = (r: Awaited<ReturnType<typeof readMoneyForAppointments>>) => (r.ok ? r.settlementRows.find((x) => x.method === "bill_total")?.reducedCents : "failed");
    for (const mode of [false, null]) expect(reducedOf(await readMoneyForAppointments(fake(tables({ stripe_livemode: mode }, reduction)), STUDIO, [A])), String(mode)).toBe(0);
    expect(reducedOf(await readMoneyForAppointments(fake(tables({ stripe_livemode: true }, reduction)), STUDIO, [A]))).toBe(3000);
  });
});
