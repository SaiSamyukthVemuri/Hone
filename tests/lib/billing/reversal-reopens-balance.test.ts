import { describe, expect, it } from "vitest";
import { addsBackToBalance, billedOutstanding, refundKindAccepted, REOPEN_CONFIRMED, visitBalance, type LedgerRefund, type VisitLedger } from "@/lib/billing/visit-payments-core";

const paid: VisitLedger = {
  bill: { id: "b", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
  cards: [],
  externals: [{ kind: "external", id: "e1", method: "paid_cash", amountCents: 10000, state: "confirmed", at: "t", note: null }],
  refunds: [],
};
const reversal = (o: Partial<LedgerRefund> = {}): LedgerRefund => ({
  id: "r1", amountCents: 4000, kind: "payment_reversal", status: "succeeded", attemptId: null, externalPaymentId: "e1", reason: "x", at: "t",
  platformFeeReturnedCents: null, reopensBalance: true, ...o,
});
const owed = (refunds: LedgerRefund[]) => visitBalance({ ...paid, refunds });

describe("PRODUCT RULE (Sam, 12 Dec 2026): an owner-chosen payment reversal reopens the balance once it succeeds", () => {
  it("a succeeded reversal stamped reopensBalance makes $40 owed and collectable again", () => {
    expect(owed([reversal()])).toMatchObject({ owedCents: 4000, collectableCents: 4000, testCardRoomCents: 4000 });
  });
  it("a pending or failed reversal reopens nothing", () => {
    for (const status of ["pending_stripe", "failed"] as const) expect(owed([reversal({ status })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
  });
  it("a reversal that is not stamped (recorded before 0462, observed in Stripe, or a legacy mirror) reopens nothing", () => {
    expect(owed([reversal({ reopensBalance: undefined })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
    expect(owed([reversal({ reopensBalance: undefined, observed: true })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
  });
  it("a reopened balance is bounded by what was returned: two reversals of $40 and $10 reopen exactly $50", () => {
    expect(owed([reversal(), reversal({ id: "r2", amountCents: 1000 })])).toMatchObject({ owedCents: 5000, collectableCents: 5000 });
  });
  it("collecting the reopened amount closes it again", () => {
    const recollected: VisitLedger = { ...paid, refunds: [reversal()], externals: [...paid.externals, { kind: "external", id: "e2", method: "paid_cash", amountCents: 4000, state: "confirmed", at: "t", note: null }] };
    expect(visitBalance(recollected)).toMatchObject({ owedCents: 0, collectableCents: 0 });
  });
  it("a price reduction keeps its rule: it adds back only what the bill dropped by", () => {
    expect(addsBackToBalance({ status: "succeeded", kind: "price_reduction" })).toBe(true);
    expect(addsBackToBalance({ status: "pending_stripe", kind: "price_reduction" })).toBe(false);
    expect(addsBackToBalance({ status: "succeeded", kind: "payment_reversal" })).toBe(false);
    expect(addsBackToBalance({ status: "succeeded", kind: "payment_reversal", reopensBalance: true })).toBe(true);
    expect(addsBackToBalance({ status: "failed", kind: "payment_reversal", reopensBalance: true })).toBe(false);
  });
  it("the unpaid-visits answer counts it the same way as checkout", () => {
    const bill = { totalCents: 10000, currency: "cad", externals: [{ amountCents: 10000, state: "confirmed" }] };
    expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status: "succeeded", kind: "payment_reversal", reopensBalance: true }] }, []))
      .toMatchObject({ kind: "owed", outstandingCents: 4000 });
    for (const status of ["pending_stripe", "failed"]) {
      expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status, kind: "payment_reversal", reopensBalance: true }] }, []).kind).not.toBe("owed");
    }
    expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status: "succeeded", kind: "payment_reversal" }] }, [])).toEqual({ kind: "paid" });
  });
});

describe("a payment reversal needs the owner's explicit confirmation", () => {
  it("a price reduction needs none; a reversal only with the exact confirmation; nothing else is a kind", () => {
    expect(refundKindAccepted("price_reduction", null)).toBe(true);
    expect(refundKindAccepted("payment_reversal", REOPEN_CONFIRMED)).toBe(true);
    for (const c of [null, undefined, "", "no", "true", "YES"]) expect(refundKindAccepted("payment_reversal", c)).toBe(false);
    for (const k of [null, "", "discount"]) expect(refundKindAccepted(k, REOPEN_CONFIRMED)).toBe(false);
  });
});
