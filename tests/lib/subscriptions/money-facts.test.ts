import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { disputeFacts, eventFacts, paymentFact, readMoneySince, refundFacts, type MoneyFact } from "@/lib/subscriptions/money-facts";

const ATTEMPT = "11111111-1111-4111-8111-111111111111";
const AT = Date.UTC(2026, 11, 3, 15) / 1000;
const tax = (amount: number, country: string, state: string | null, tax_type: string) => ({ amount, tax_behavior: "exclusive", taxability_reason: "standard_rated", tax_rate_details: { tax_rate: { country, state, tax_type } } });
const invoice = (over: object = {}) => ({
  id: "in_1", livemode: false, status: "paid", currency: "cad", amount_paid: 11088, total: 11088, created: AT - 60, status_transitions: { paid_at: AT },
  parent: { subscription_details: { metadata: { hone_attempt_id: ATTEMPT } } }, automatic_tax: { enabled: true, status: "complete" },
  total_taxes: [tax(495, "CA", null, "gst"), tax(693, "CA", "BC", "pst")], lines: { data: [{ period: { end: AT + 30 * 86400 } }] },
  payments: { data: [{ status: "paid", payment: { payment_intent: "pi_1" } }] }, ...over,
}) as unknown as Stripe.Invoice;
const each = <T,>(rows: T[]) => ({ data: rows, async *[Symbol.asyncIterator]() { yield* rows; } });
function stripe(over: { invoice?: Stripe.Invoice; notes?: object[]; refunds?: object[]; disputes?: object[] } = {}) {
  const inv = over.invoice ?? invoice();
  return {
    invoices: { retrieve: vi.fn(async () => inv), list: vi.fn(() => each([inv])) },
    invoicePayments: { list: vi.fn(async () => ({ data: [{ invoice: inv.id }] })) },
    creditNotes: { list: vi.fn(async () => ({ data: over.notes ?? [] })) },
    refunds: { list: vi.fn(() => each(over.refunds ?? [])), retrieve: vi.fn(async () => over.refunds![0]) },
    disputes: { list: vi.fn(() => each(over.disputes ?? [])), retrieve: vi.fn(async () => over.disputes![0]) },
    paymentIntents: { retrieve: vi.fn(async () => ({ latest_charge: { balance_transaction: { id: "txn_1", fee: 352, currency: "cad" } } })) },
  } as unknown as Stripe;
}
const refund = (over: object = {}) => ({ id: "re_1", status: "succeeded", amount: 11088, payment_intent: "pi_1", created: AT + 100, ...over }) as unknown as Stripe.Refund;
const short = (facts: MoneyFact[]) => facts.map((f) => [f.kind, f.source_id, f.total_cents, f.tax_cents]);

describe("a paid invoice", () => {
  it("keeps the total, the tax and each place of it", () => {
    expect(paymentFact(invoice(), false)).toMatchObject({
      kind: "payment", source_id: "in_1", attempt_id: ATTEMPT, total_cents: 11088, tax_cents: 1188, tax_off: false, happened_at: "2026-12-03T15:00:00.000Z", paid_until: "2027-01-02T15:00:00.000Z",
      taxes: [{ place: "CA", tax: "GST", cents: 495 }, { place: "CA-BC", tax: "PST", cents: 693 }],
    });
  });
  it("does not guess the tax when credit paid a part of it", () => {
    expect(paymentFact(invoice({ amount_paid: 5000 }), false)).toMatchObject({ total_cents: 5000, tax_cents: null, taxes: [] });
  });
  it("marks an invoice that was paid while tax was off", () => {
    expect(paymentFact(invoice({ total_taxes: [], automatic_tax: { enabled: false, status: null } }), false)).toMatchObject({ tax_cents: 0, tax_off: true });
  });
  it.each([["the other mode", { livemode: true }], ["unpaid", { status: "open" }], ["nothing paid", { amount_paid: 0 }], ["not a Hone subscription", { parent: null }], ["a strange purchase id", { parent: { subscription_details: { metadata: { hone_attempt_id: "x" } } } }]])("leaves out %s", (_, over) => {
    expect(paymentFact(invoice(over), false)).toBeNull();
  });
});

describe("money that went back", () => {
  it("a full refund returns the whole tax without another read", async () => {
    const s = stripe();
    expect(short(await refundFacts(s, false, refund()))).toEqual([["refund", "re_1", 11088, 1188]]);
    expect(s.creditNotes.list).not.toHaveBeenCalled();
  });
  it("a partial refund takes its tax from its own credit note, and stays unknown without one", async () => {
    const one = stripe({ invoice: invoice({ total: 10395, amount_paid: 10395, total_taxes: [tax(495, "CA", null, "gst")] }), notes: [{ total: 2100, total_taxes: [{ amount: 100 }], refunds: [{ refund: "re_1" }] }] });
    expect(await refundFacts(one, false, refund({ amount: 2100 }))).toMatchObject([{ tax_cents: 100, taxes: [{ place: "CA", tax: "GST", cents: 100 }] }]);
    expect(await refundFacts(stripe({ notes: [{ total: 2100, total_taxes: [], refunds: [{ refund: "re_other" }] }] }), false, refund({ amount: 2100 }))).toMatchObject([{ tax_cents: null, taxes: [] }]);
  });
  it("does not name the places of a partial refund when there was more than one tax", async () => {
    const s = stripe({ notes: [{ total: 2240, total_taxes: [{ amount: 100 }, { amount: 140 }], refunds: [{ refund: { id: "re_1" } }] }] });
    expect(await refundFacts(s, false, refund({ amount: 2240 }))).toMatchObject([{ tax_cents: 240, taxes: [] }]);
  });
  it("waits for a refund that is not decided, and gives a failed one back", async () => {
    expect(await refundFacts(stripe(), false, refund({ status: "pending" }))).toEqual([]);
    expect(short(await refundFacts(stripe(), false, refund({ status: "failed" })))).toEqual([["refund", "re_1", 11088, 1188], ["refund_failed", "re_1", 11088, 1188]]);
  });
  it("a refund of something else than a Hone invoice is not ours", async () => {
    const s = stripe();
    vi.mocked(s.invoicePayments.list).mockResolvedValue({ data: [] } as never);
    expect([await refundFacts(s, false, refund()), await refundFacts(s, false, refund({ payment_intent: null }))]).toEqual([[], []]);
  });
  it("a dispute counts when Stripe moves the money, and again when it gives it back", async () => {
    const dispute = (moves: number[]) => ({ id: "dp_1", livemode: false, payment_intent: "pi_1", amount: 11088, balance_transactions: moves.map((amount, i) => ({ amount, created: AT + i })) }) as unknown as Stripe.Dispute;
    expect(await disputeFacts(stripe(), false, dispute([]))).toEqual([]);
    expect(short(await disputeFacts(stripe(), false, dispute([-11088, 11088])))).toEqual([["dispute", "dp_1", 11088, 1188], ["dispute_won", "dp_1", 11088, 1188]]);
  });
});

describe("what is read from Stripe", () => {
  it("an event brings the payment and the fee Stripe kept, and other events read nothing", async () => {
    const s = stripe();
    expect(short(await eventFacts(s, false, { type: "invoice.paid", object: { id: "in_1" } }))).toEqual([["payment", "in_1", 11088, 1188], ["stripe_fee", "txn_1", 352, 0]]);
    const quiet = stripe();
    expect(await eventFacts(quiet, false, { type: "customer.updated", object: { id: "cus_1" } })).toEqual([]);
    expect(quiet.invoices.retrieve).not.toHaveBeenCalled();
  });
  it("a comparison reads payments, refunds and disputes from one moment on, and saves them bit by bit", async () => {
    const s = stripe({ refunds: [refund()], disputes: [{ id: "dp_1", livemode: false, payment_intent: "pi_1", amount: 11088, balance_transactions: [{ amount: -11088, created: AT }] }] });
    const saved: MoneyFact[][] = [];
    await readMoneySince(s, false, AT, async (facts) => { saved.push(facts); });
    expect(saved.map((facts) => facts.map((f) => f.kind))).toEqual([["payment", "stripe_fee"], ["refund"], ["dispute"]]);
    for (const list of [s.invoices.list, s.refunds.list, s.disputes.list]) expect(list).toHaveBeenCalledWith(expect.objectContaining({ created: { gte: AT } }));
  });
});
