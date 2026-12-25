import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VisitMoneyBlock } from "@/components/visit-money-block";
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, visitPaymentStatus, type VisitLedger } from "@/lib/billing/visit-payments-core";
import { visitMoneySummary, refundStatusLabel } from "@/lib/billing/visit-money";
import { refundEffectCopy } from "@/components/split-visit-payments";
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), refundExternalPaymentAction: vi.fn(), runSplitCardPaymentAction: vi.fn(),
  confirmTransferAction: vi.fn(), sendSplitCardReceiptAction: vi.fn(), getSplitStateAction: vi.fn(), startSplitBillAction: vi.fn(),
  requestSplitCardRefundAction: vi.fn(), resolveRefundReviewAction: vi.fn(), refundSplitCardAction: vi.fn(), pollSplitCardAction: vi.fn(),
}));
const base: VisitLedger = {
  bill: { id: "b", totalCents: 22500, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
  cards: [{ kind: "card", id: "c1", amountCents: 10000, status: "succeeded", at: "t", platformFeeCents: null }],
  externals: [
    { kind: "external", id: "e1", method: "paid_cash", amountCents: 5000, state: "confirmed", at: "t", note: null },
    { kind: "external", id: "e2", method: "paid_e_transfer", amountCents: 7500, state: "confirmed", at: "t", note: null },
  ],
  refunds: [{ id: "r1", amountCents: 4000, kind: "payment_reversal", status: "succeeded", attemptId: "c1", externalPaymentId: null, reason: "x", at: "t", platformFeeReturnedCents: null }],
};
const checkout = (ledger: VisitLedger) => renderToStaticMarkup(createElement(SplitVisitPayments as never, { appointmentId: "a", currency: "cad", country: "CA", state: { ledger, balance: visitBalance(ledger) }, onChanged: () => undefined } as never));
const visitPage = (ledger: VisitLedger) => renderToStaticMarkup(createElement(VisitMoneyBlock, { summary: visitMoneySummary(ledger), currency: "cad" }));
const cell = (html: string, id: string) => new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(html)?.[1];
const labels = (html: string) => [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]);
describe("checkout panel", () => {
  it("shows Collected $225.00, Refunded $40.00, Net $185.00 and no 'Received'", () => {
    const out = checkout(base);
    expect([cell(out, "money-collected"), cell(out, "money-refunded"), cell(out, "money-net")]).toEqual(["$225.00 CAD", "$40.00 CAD", "$185.00 CAD"]);
    expect(labels(out)).toEqual(["Remaining balance", "Bill total", "Collected", "Refunded", "Net"]);
    expect(labels(out)).not.toContain("Received");
    expect(labels(out)).toContain("Remaining balance");
    expect(labels(out)).not.toContain("Still to collect");
  });
  it("says part paid, paid in full or refunded only when the ledger says so", () => {
    const owed: VisitLedger = { ...base, externals: [base.externals[0], { ...base.externals[1], amountCents: 3500 }], refunds: [] };
    expect(checkout(owed)).toContain("Part paid");
    expect(checkout(owed)).toMatch(/role="progressbar" aria-label="Share of the bill paid"[^>]*aria-valuenow="82"/);
    const paid = checkout({ ...base, refunds: [] });
    expect(paid).toContain("Paid in full");
    expect(paid).not.toContain("progressbar");
    const unpaid = checkout({ ...base, cards: [], externals: [], refunds: [] });
    const refundRunning = checkout({ ...base, refunds: [{ ...base.refunds[0], status: "pending_stripe" }] });
    const transferWaiting = checkout({ ...base, cards: [], externals: [{ ...base.externals[1], amountCents: 22500, state: "pending_confirmation" }], refunds: [] });
    for (const out of [checkout(base), unpaid, refundRunning, transferWaiting]) expect(out).not.toMatch(/Paid in full|Part paid|progressbar/);
  });
  it("PRODUCT RULE: a refunded, fully paid visit has Remaining balance $0.00 on checkout", () => {
    const out = checkout(base);
    expect(cell(out, "split-collectable")).toBe("$0.00 CAD");
  });
  it("a genuinely unpaid bill still shows what is owed: $225 bill, $185 received -> Remaining balance $40.00", () => {
    const unpaid: VisitLedger = { ...base, externals: [base.externals[0], { ...base.externals[1], amountCents: 3500 }], refunds: [] };
    const out = checkout(unpaid);
    expect([cell(out, "money-collected"), cell(out, "money-refunded"), cell(out, "money-net"), cell(out, "split-collectable")]).toEqual(["$185.00 CAD", "$0.00 CAD", "$185.00 CAD", "$40.00 CAD"]);
  });
  it("an unpaid bill WITH a reversal is told apart: the reversal leaves what is owed unchanged", () => {
    const unpaidRefunded: VisitLedger = { ...base, externals: [base.externals[0], { ...base.externals[1], amountCents: 3500 }] };
    const out = checkout(unpaidRefunded);
    expect([cell(out, "money-collected"), cell(out, "money-refunded"), cell(out, "money-net"), cell(out, "split-collectable")]).toEqual(["$185.00 CAD", "$40.00 CAD", "$145.00 CAD", "$40.00 CAD"]);
  });
  it("a pending refund shows 'Refund pending $40.00' and says Net is not final, and Refunded stays $0.00", () => {
    const out = checkout({ ...base, refunds: [{ ...base.refunds[0], status: "pending_stripe" }] });
    expect(cell(out, "money-refunded")).toBe("$0.00 CAD");
    expect(cell(out, "money-refund_pending")).toBe("$40.00 CAD");
    expect(labels(out)).toContain("Refund pending");
    expect(out).toContain("Not counted in Refunded or Net until Stripe confirms it.");
  });
  it("a transfer still waiting is shown as Waiting, not as Collected", () => {
    const out = checkout({ ...base, externals: [base.externals[0], { ...base.externals[1], state: "pending_confirmation" }] });
    expect(cell(out, "money-collected")).toBe("$150.00 CAD");
    expect(cell(out, "money-waiting")).toBe("$75.00 CAD");
  });
  it("an open review says so", () => {
    const out = checkout({ ...base, reviewOpen: true, reviews: [{ id: "rv", amountCents: 1000, settled: false }] });
    expect(out).toContain("waiting for you to confirm");
    expect(cell(out, "money-refund_pending")).toBe("$10.00 CAD");
  });
});
describe("a part-paid bill says Part paid with its total, paid and balance owing", () => {
  const example: VisitLedger = {
    bill: { id: "b", totalCents: 11300, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
    cards: [], refunds: [],
    externals: [{ kind: "external", id: "e1", method: "paid_cash", amountCents: 5000, state: "confirmed", at: "t", note: null }],
  };
  const block = (l: VisitLedger) => renderToStaticMarkup(createElement(VisitMoneyBlock, { summary: visitMoneySummary(l), currency: "cad", stillToCollectCents: visitBalance(l)!.owedCents, status: visitPaymentStatus(l) }));
  const line = "Part paid · Total $113.00 · Paid $50.00 · Remaining balance $63.00";
  const pendingCard = { kind: "card" as const, id: "c1", amountCents: 6300, status: "pending_stripe", at: "t", platformFeeCents: null };
  const transfer = { kind: "external" as const, id: "e2", method: "paid_e_transfer" as const, amountCents: 6300, state: "pending_confirmation" as const, at: "t", note: null };
  it("on checkout and on the visit page", () => {
    expect(checkout(example)).toContain(line);
    expect(block(example)).toContain(line);
  });
  it("an unconfirmed transfer is never in Paid", () => {
    expect(checkout({ ...example, externals: [...example.externals, transfer] })).toContain(`${line} · Payment not confirmed $63.00`);
    expect(checkout({ ...example, externals: [transfer] })).not.toContain("Part paid");
  });
  it("a card charge still pending says Payment not confirmed and shows no balance", () => {
    for (const html of [checkout({ ...example, cards: [pendingCard] }), block({ ...example, cards: [pendingCard] })]) {
      expect(html).toContain("Payment not confirmed");
      expect(html).not.toMatch(/Part paid|Remaining balance/);
    }
  });
  it("a test card is not a payment, and a bill paid in full is not Part paid", () => {
    expect(visitPaymentStatus({ ...example, externals: [], cards: [{ ...pendingCard, status: "succeeded", test: true }] })).toEqual({ kind: "none" });
    expect(visitPaymentStatus({ ...example, externals: [{ ...example.externals[0], amountCents: 11300 }] })).toEqual({ kind: "none" });
  });
});
describe("visit page (session payment card)", () => {
  it("shows the same three labels and figures", () => {
    const out = visitPage(base);
    expect(labels(out)).toEqual(["Collected", "Refunded", "Net"]);
    expect([cell(out, "visit-money-collected"), cell(out, "visit-money-refunded"), cell(out, "visit-money-net")]).toEqual(["$225.00 CAD", "$40.00 CAD", "$185.00 CAD"]);
    expect(out).not.toMatch(/Paid/);
  });
  it("shows Remaining balance under Net when given: $0.00 after a refund of a fully paid visit, $40.00 for the unpaid bill", () => {
    const render = (c: number) => renderToStaticMarkup(createElement(VisitMoneyBlock, { summary: visitMoneySummary(base), currency: "cad", stillToCollectCents: c }));
    expect(cell(render(0), "visit-money-still_to_collect")).toBe("$0.00 CAD");
    expect(cell(render(4000), "visit-money-still_to_collect")).toBe("$40.00 CAD");
    expect(visitPage(base)).not.toContain("Remaining balance");
  });
  it("money still owed is the largest figure; with nothing owed it is Net", () => {
    const largest = (c: number) => [...renderToStaticMarkup(createElement(VisitMoneyBlock, { summary: visitMoneySummary(base), currency: "cad", stillToCollectCents: c }))
      .matchAll(/<dd class="[^"]*text-2xl[^"]*" data-testid="visit-money-(\w+)"/g)].map((m) => m[1]);
    expect(largest(4000)).toEqual(["still_to_collect"]);
    expect(largest(0)).toEqual(["net"]);
  });
  it("a pending refund is its own line and Net is flagged not final", () => {
    const out = visitPage({ ...base, refunds: [{ ...base.refunds[0], status: "pending_stripe" }] });
    expect(labels(out)).toEqual(["Collected", "Refunded", "Net", "Refund pending"]);
    expect(out).toContain("Not counted in Refunded or Net until Stripe confirms it.");
  });
  it("checkout and the visit page cannot disagree: the same summary feeds both", () => {
    const a = checkout(base), b = visitPage(base);
    expect([cell(a, "money-collected"), cell(a, "money-refunded"), cell(a, "money-net")]).toEqual([cell(b, "visit-money-collected"), cell(b, "visit-money-refunded"), cell(b, "visit-money-net")]);
  });
});
describe("refund status and the confirmation copy (operator, 27 Nov 2026)", () => {
  it("Partially refunded for the $225 / $40 case, Fully refunded when everything came back, nothing when nothing did", () => {
    expect(refundStatusLabel(visitMoneySummary(base))).toBe("Partially refunded");
    expect(refundStatusLabel(visitMoneySummary({ ...base, refunds: [{ ...base.refunds[0], amountCents: 22500 }] }))).toBe("Fully refunded");
    expect(refundStatusLabel(visitMoneySummary({ ...base, refunds: [] }))).toBeNull();
    expect(refundStatusLabel(visitMoneySummary({ ...base, refunds: [{ ...base.refunds[0], status: "pending_stripe" }] }))).toBeNull();
  });
  it("shows it on checkout and on the visit page", () => {
    expect(cell(checkout(base), "money-refund-status")).toBe("Partially refunded");
    expect(cell(visitPage(base), "visit-money-refund-status")).toBe("Partially refunded");
    expect(cell(checkout({ ...base, refunds: [] }), "money-refund-status")).toBeUndefined();
  });
  it("the confirmation states the true effect and never promises a reopened balance", () => {
    expect(refundEffectCopy({ kind: "payment_reversal", amount: "$40.00 CAD", card: true, method: "Card", balanceDue: "$0.00 CAD", settled: true }))
      .toBe("Refund $40.00 CAD to the card. The visit stays paid: Remaining balance stays $0.00 CAD.");
    expect(refundEffectCopy({ kind: "payment_reversal", amount: "$40.00 CAD", card: false, method: "Cash", balanceDue: "$40.00 CAD", settled: false }))
      .toBe("Refund $40.00 CAD back to the client (cash). Remaining balance stays $40.00 CAD.");
    expect(refundEffectCopy({ kind: "price_reduction", amount: "$40.00 CAD", card: true, method: "Card", balanceDue: "$0.00 CAD", settled: true }))
      .toBe("Reduce the bill by $40.00 CAD and refund $40.00 CAD to the card. The visit stays paid: Remaining balance stays $0.00 CAD.");
    for (const kind of ["payment_reversal", "price_reduction"] as const) expect(refundEffectCopy({ kind, amount: "$1.00", card: true, method: "Card", balanceDue: "$0.00", settled: true })).not.toMatch(/due again|reopen|owed again|becomes due/i);
  });
  it("the form's own choices no longer say a returned payment becomes due again", () => {
    const html = renderToStaticMarkup(createElement(SplitVisitPayments as never, { appointmentId: "a", currency: "cad", country: "CA", state: { ledger: base, balance: visitBalance(base) } }));
    expect(html).not.toMatch(/becomes due again/);
  });
});
describe("Remaining balance counts a pending transfer", () => {
  const pending: VisitLedger = {
    bill: { id: "b", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
    cards: [], refunds: [],
    externals: [{ kind: "external", id: "e1", method: "paid_e_transfer", amountCents: 10000, state: "pending_confirmation", at: "t", note: null }],
  };
  it("checkout shows Remaining balance $100.00 while the limit (collectable) stays $0", () => {
    expect(visitBalance(pending)).toMatchObject({ collectableCents: 0, owedCents: 10000 });
    expect(cell(checkout(pending), "split-collectable")).toBe("$100.00 CAD");
  });
  it("the visit summary block shows the same $100.00 when fed owedCents", () => {
    const b = visitBalance(pending)!;
    const html = renderToStaticMarkup(createElement(VisitMoneyBlock, { summary: visitMoneySummary(pending), currency: "cad", stillToCollectCents: b.owedCents }));
    expect(cell(html, "visit-money-still_to_collect")).toBe("$100.00 CAD");
  });
  it("the page feeds the summary from owedCents, not collectableCents", () => {
    const src = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8") as string;
    expect(src).toMatch(/billedStillToCollectCents = [^\n]*owedCents/);
    expect(src).not.toMatch(/billedStillToCollectCents = [^\n]*collectableCents/);
  });
});
describe("rollout off: an existing ledger and its recovery actions stay, new collection goes", () => {
  const pend: VisitLedger = {
    bill: { id: "b", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" },
    cards: [], refunds: [],
    externals: [{ kind: "external", id: "e1", method: "paid_e_transfer", amountCents: 4000, state: "pending_confirmation", at: "t", note: null }],
  };
  const render = (collectionEnabled: boolean) => renderToStaticMarkup(createElement(SplitVisitPayments as never, { appointmentId: "a", currency: "cad", country: "CA", collectionEnabled, state: { ledger: pend, balance: visitBalance(pend) }, onChanged: () => undefined } as never));
  it("with collection off the ledger and the transfer's confirm action are shown, and 'Add a payment' is not", () => {
    const html = render(false);
    expect(html).toContain('data-testid="split-history"');
    expect(html).toContain('data-testid="split-pending-transfer"');
    expect(html).not.toContain("Add a payment");
  });
  it("with collection on (the default) the form is offered as before", () => {
    const html = renderToStaticMarkup(createElement(SplitVisitPayments as never, { appointmentId: "a", currency: "cad", country: "CA", state: { ledger: { ...pend, externals: [] }, balance: visitBalance({ ...pend, externals: [] }) }, onChanged: () => undefined } as never));
    expect(html).toContain("Add a payment");
  });
});
describe("owedCents is received-money only; reservations reduce collectable, never owed", () => {
  const bill = { id: "b", totalCents: 10000, currency: "cad" as const, referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t" };
  const card = (status: string) => ({ kind: "card", id: "c1", amountCents: 10000, status, at: "t", platformFeeCents: null }) as never;
  it.each(["ready", "pending_stripe"])("a 100-dollar bill with a %s card attempt: 100 owed, 0 collectable", (status) => {
    expect(visitBalance({ bill, cards: [card(status)], externals: [], refunds: [] })).toMatchObject({ owedCents: 10000, collectableCents: 0 });
  });
  it("a succeeded live card is received: $0 owed", () => {
    expect(visitBalance({ bill, cards: [card("succeeded")], externals: [], refunds: [] })).toMatchObject({ owedCents: 0, collectableCents: 0 });
  });
  it("the earlier case still holds: a $100 transfer awaiting confirmation is $100 owed, $0 collectable", () => {
    const ext = [{ kind: "external", id: "e1", method: "paid_e_transfer", amountCents: 10000, state: "pending_confirmation", at: "t", note: null }] as never;
    expect(visitBalance({ bill, cards: [], externals: ext, refunds: [] })).toMatchObject({ owedCents: 10000, collectableCents: 0 });
  });
  it("cash confirmed $40 plus a ready $60 card: $60 owed, $0 collectable", () => {
    const ext = [{ kind: "external", id: "e1", method: "paid_cash", amountCents: 4000, state: "confirmed", at: "t", note: null }] as never;
    const c = { ...(card("ready") as object), amountCents: 6000 } as never;
    expect(visitBalance({ bill, cards: [c], externals: ext, refunds: [] })).toMatchObject({ owedCents: 6000, collectableCents: 0 });
  });
});
