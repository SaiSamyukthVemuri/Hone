import { describe, expect, it } from "vitest";
import { addsBackToBalance, billedOutstanding, defaultRefundPayer, needsReconciliation, parseReversalDecision, reconcileChoice, refundChoice, REOPEN_CONFIRMED, visitBalance, type LedgerRefund, type VisitLedger } from "@/lib/billing/visit-payments-core";

const paid: VisitLedger = {
  bill: { id: "b", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
  cards: [],
  externals: [{ kind: "external", id: "e1", method: "paid_cash", amountCents: 10000, state: "confirmed", at: "t", note: null }],
  refunds: [],
};
const reversal = (o: Partial<LedgerRefund> = {}): LedgerRefund => ({
  id: "r1", amountCents: 4000, kind: "payment_reversal", status: "succeeded", attemptId: null, externalPaymentId: "e1", reason: "x", at: "t",
  platformFeeReturnedCents: null, reversalDecision: "client_owes", ...o,
});
const owed = (refunds: LedgerRefund[]) => visitBalance({ ...paid, refunds });

describe("PRODUCT RULE (Sam, 12 Dec 2026): a reversal the owner says the client owes reopens the balance once it succeeds", () => {
  it("a succeeded reversal decided client_owes makes $40 owed and collectable again", () => {
    expect(owed([reversal()])).toMatchObject({ owedCents: 4000, collectableCents: 4000, testCardRoomCents: 4000 });
  });
  it("a pending or failed reversal reopens nothing", () => {
    for (const status of ["pending_stripe", "failed"] as const) expect(owed([reversal({ status })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
  });
  it("a reversal with no decision (recorded before 0462, observed in Stripe, or a legacy mirror) reopens nothing", () => {
    expect(owed([reversal({ reversalDecision: undefined })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
    expect(owed([reversal({ reversalDecision: undefined, observed: true })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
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
    expect(addsBackToBalance({ status: "succeeded", kind: "payment_reversal", reversalDecision: "client_owes" })).toBe(true);
    expect(addsBackToBalance({ status: "failed", kind: "payment_reversal", reversalDecision: "client_owes" })).toBe(false);
  });
  it("the unpaid-visits answer counts it the same way as checkout", () => {
    const bill = { totalCents: 10000, currency: "cad", externals: [{ amountCents: 10000, state: "confirmed" }] };
    expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status: "succeeded", kind: "payment_reversal", reversalDecision: "client_owes" }] }, []))
      .toMatchObject({ kind: "owed", outstandingCents: 4000 });
    for (const status of ["pending_stripe", "failed"]) {
      expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status, kind: "payment_reversal", reversalDecision: "client_owes" }] }, []).kind).not.toBe("owed");
    }
    expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status: "succeeded", kind: "payment_reversal" }] }, [])).toEqual({ kind: "paid" });
  });
});

describe("LIABILITY RULE (Sam, 12 Dec 2026): insurer-owed money never becomes client-owed automatically", () => {
  const open = ["payer_unknown", "paid_by_insurer"] as const;
  it("an insurer reversal does not change the client's balance, and stays for the owner to reconcile", () => {
    const r = reversal({ reversalDecision: "paid_by_insurer" });
    expect(owed([r])).toMatchObject({ owedCents: 0, collectableCents: 0, testCardRoomCents: 0 });
    expect(needsReconciliation(r)).toBe(true);
  });
  it("an unknown-payer reversal (every reversal starts here) changes nothing and requires the owner's reconciliation", () => {
    const r = reversal({ reversalDecision: "payer_unknown" });
    expect(owed([r])).toMatchObject({ owedCents: 0, collectableCents: 0 });
    expect(needsReconciliation(r)).toBe(true);
  });
  it("a client reversal still reopens, and needs no reconciliation; client_does_not_owe closes it with nothing owed", () => {
    expect(owed([reversal({ reversalDecision: "client_owes" })])).toMatchObject({ owedCents: 4000 });
    expect(needsReconciliation(reversal({ reversalDecision: "client_owes" }))).toBe(false);
    expect(owed([reversal({ reversalDecision: "client_does_not_owe" })])).toMatchObject({ owedCents: 0, collectableCents: 0 });
    expect(needsReconciliation(reversal({ reversalDecision: "client_does_not_owe" }))).toBe(false);
  });
  it("a pending or failed open reversal is not yet money to reconcile", () => {
    for (const d of open) for (const status of ["pending_stripe", "failed"] as const) expect(needsReconciliation(reversal({ reversalDecision: d, status }))).toBe(false);
  });
  it("the unpaid-visits answer and the statement's add-back never count an insurer or unknown reversal", () => {
    const bill = { totalCents: 10000, currency: "cad", externals: [{ amountCents: 10000, state: "confirmed" }] };
    for (const d of open) {
      expect(billedOutstanding({ ...bill, refunds: [{ amountCents: 4000, status: "succeeded", kind: "payment_reversal", reversalDecision: d }] }, [])).toEqual({ kind: "paid" });
      expect(addsBackToBalance({ status: "succeeded", kind: "payment_reversal", reversalDecision: d })).toBe(false);
    }
    expect(addsBackToBalance({ status: "succeeded", kind: "price_reduction", reversalDecision: "client_owes" })).toBe(true);
    expect(addsBackToBalance({ status: "succeeded", kind: "observed", reversalDecision: "client_owes" })).toBe(false);
  });
  it("an unrecognised decision read from the database is dropped, never read as client_owes", () => {
    for (const v of ["CLIENT_OWES", "client", "", null, undefined, true]) expect(parseReversalDecision(v)).toBeUndefined();
    expect(parseReversalDecision("client_owes")).toBe("client_owes");
  });
});

describe("the owner's payer choice: unknown is the safe default, and only an explicit client payer with confirmation reopens", () => {
  it("a price reduction takes no payer", () => {
    expect(refundChoice("price_reduction", null, null)).toEqual({ kind: "price_reduction", decision: null });
  });
  it("a reversal: client with the exact confirmation is client_owes; insurer is paid_by_insurer; unknown records no decision", () => {
    expect(refundChoice("payment_reversal", "client", REOPEN_CONFIRMED)).toEqual({ kind: "payment_reversal", decision: "client_owes" });
    expect(refundChoice("payment_reversal", "insurer", null)).toEqual({ kind: "payment_reversal", decision: "paid_by_insurer" });
    expect(refundChoice("payment_reversal", "insurer", REOPEN_CONFIRMED)).toEqual({ kind: "payment_reversal", decision: "paid_by_insurer" });
    expect(refundChoice("payment_reversal", "unknown", REOPEN_CONFIRMED)).toEqual({ kind: "payment_reversal", decision: null });
  });
  it("a client payer without the exact confirmation, or any other payer value, is refused", () => {
    for (const c of [null, undefined, "", "no", "true", "YES"]) expect(refundChoice("payment_reversal", "client", c)).toBeNull();
    for (const p of [null, undefined, "", "Client", "client_owes", "insurance"]) expect(refundChoice("payment_reversal", p, REOPEN_CONFIRMED)).toBeNull();
    for (const k of [null, "", "discount"]) expect(refundChoice(k, "client", REOPEN_CONFIRMED)).toBeNull();
  });
  it("reconciling later: client_owes needs the confirmation; paid_by_insurer and client_does_not_owe do not; nothing else is a decision", () => {
    expect(reconcileChoice("client_owes", REOPEN_CONFIRMED)).toBe("client_owes");
    expect(reconcileChoice("client_owes", "")).toBeNull();
    expect(reconcileChoice("client_does_not_owe", null)).toBe("client_does_not_owe");
    expect(reconcileChoice("paid_by_insurer", null)).toBe("paid_by_insurer");
    for (const d of ["payer_unknown", "", null, "CLIENT_OWES"]) expect(reconcileChoice(d, REOPEN_CONFIRMED)).toBeNull();
  });
});
describe("DEFAULT PAYER (Sam, 12 Dec 2026): Not sure unless a recorded payment names the payer", () => {
  it("no payment method Hone records today names a payer, so a refund of any of them starts at unknown", () => {
    for (const m of ["card", "paid_cash", "paid_e_transfer", "paid_other_external", "", "constructor", "client", "insurer"]) expect(defaultRefundPayer(m)).toBe("unknown");
  });
});
