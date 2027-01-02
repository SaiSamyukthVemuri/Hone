import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/financials/statements/c1", useSearchParams: () => new URLSearchParams() }));
import { billingViewFromStatement } from "@/app/(app)/clients/[id]/_profile/tabs/billing-data";
import { ClientStatementView } from "@/app/(app)/financials/statements/client-statement-view";
import { StatementPrintView } from "@/app/(app)/financials/statements/statement-print-view";
import { PILL_TONE } from "@/app/(app)/financials/statements/statements-chrome";
import type { StatementCardRow } from "@/lib/finance/statement";
import { buildStatementDocument } from "@/lib/finance/statement-document";
import { assembleClientInputs, type AssembleSettlementRow } from "@/lib/finance/statement-document-assemble";
import { formatStatementMoney } from "@/lib/finance/statement-money";

const fmt = (c: number) => formatStatementMoney(c, "cad");
const card = (over: Partial<StatementCardRow> = {}): StatementCardRow => ({
  appointmentId: "a1", chargeReason: "session_payment", status: "succeeded", amountCents: 5000, currency: "cad", refundStatus: null, refundAmountCents: null,
  providerRefundStatus: null, stripeRefundId: null, cumulativeFullRefundVerified: false, stripeLivemode: true, ...over,
});
const returned = (cents: number, over: Partial<StatementCardRow> = {}) =>
  card({ amountCents: cents, refundStatus: "succeeded", refundAmountCents: cents, providerRefundStatus: "succeeded", stripeRefundId: "re_1", ...over });
const row = (method: string, amountCents: number | null, over: Partial<AssembleSettlementRow> = {}): AssembleSettlementRow => ({ appointmentId: "a1", method, amountCents, currency: "cad", quotedAmountCents: null, ...over });

function shown(cardRows: StatementCardRow[], settlementRows: AssembleSettlementRow[] = []) {
  const { visits, feeItems } = assembleClientInputs({
    studioCurrency: "cad", timezone: "America/Toronto", nowIso: "2026-11-19T18:00:00Z", cardRows, settlementRows, legacyFeeRows: [],
    appointments: [...new Set([...cardRows, ...settlementRows].map((r) => r.appointmentId))].map((id, i) => ({ id, clientId: "c1", startsAt: `2026-11-0${i + 3}T15:00:00Z`, status: "completed", practitionerId: "p1", serviceId: "s1", durationMinutes: 30 })),
    serviceNames: new Map([["s1", "Service A"]]), practitionerNames: new Map([["p1", "Practitioner One"]]),
  });
  const built = buildStatementDocument({
    studioId: "s", identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null }, client: { id: "c1", name: "Client One" },
    scope: { kind: "month", month: "2026-11" }, currency: "cad", preparedOn: "2026-11-19", visits, feeItems,
  });
  if (!built.ok) throw new Error(built.error);
  const document = built.document;
  const screen = renderToStaticMarkup(createElement(ClientStatementView, { document, month: "2026-11", monthLabel: "November 2026", maxMonth: "2026-11", view: "month", notice: null, offDocumentWithMoney: 0, format: fmt } as never));
  const print = renderToStaticMarkup(createElement(StatementPrintView, { document, offDocumentWithMoney: 0, backHref: "/x", format: fmt }));
  const pill = /<span class="(inline-block rounded-\[20px\][^"]*)">([^<]*)</.exec(screen);
  const billingRow = billingViewFromStatement(document, fmt).rows[0];
  const words = [pill?.[2], /<span class="block font-medium">([^<]*)</.exec(print)?.[1], billingRow?.status];
  return { words, document, pages: [screen, print], pillClass: pill?.[1], billingTone: billingRow?.tone };
}
const bill = (quotedAmountCents: number, over: Partial<AssembleSettlementRow> = {}) => row("bill_total", null, { quotedAmountCents, ...over });
const formRefund = (cents: number, over: Partial<AssembleSettlementRow> = {}) => row("partial_refund", cents, { refundOf: "treatment", ...over });
const STILL_CONFIRMING = "A payment or refund is still being confirmed, so Net may change.";
const AWAITING = "awaiting payment confirmation";
const REFUNDED_LINE = "Nov 3, 2026 · $50.00 CAD charged · Refunded in full; whether anything is still owed is not recorded";
const same = (text: string) => [text, text, text];

describe("the words beside a refunded visit: statement, print view and Billing tab", () => {
  it("a card payment returned in full says so, and no amount, total or state moves", () => {
    const { words, document } = shown([returned(5000)]);
    expect(words).toEqual(same("Refunded in full"));
    expect(document.visits[0]).toMatchObject({ state: "unknown", reasons: ["refund_credit_unverified"], paidCents: 0, refundedCents: 5000, owedCents: null });
    expect(document.totals).toMatchObject({ paidCents: 0, refundedCents: 5000, originalPaidCents: 5000 });
    expect(document.balanceDue).toEqual({ kind: "not_established", because: "unknown_visits" });
  });
  it("a split payment returned in full, card and cash, says so", () => {
    const { words } = shown([returned(3000)], [row("paid_cash", 2000, { quotedAmountCents: 5000 }), row("partial_refund", 2000, { refundOf: "treatment" })]);
    expect(words).toEqual(same("Refunded in full"));
  });
  it.each([
    ["a split payment with only the card part returned", [returned(3000)], [row("paid_cash", 2000, { quotedAmountCents: 5000 })]],
    ["a split payment with part of the cash kept", [returned(3000)], [row("paid_cash", 2000, { quotedAmountCents: 5000 }), row("partial_refund", 1500, { refundOf: "treatment" })]],
    ["the whole fee returned while another payment is kept", [returned(5000)], [row("paid_cash", 1000, { quotedAmountCents: 5000 })]],
    ["a returned payment smaller than the agreed fee", [returned(2000)], [row("waived", 0, { quotedAmountCents: 5000 })]],
    ["a partial refund recorded on the card payment", [card({ refundStatus: "succeeded", refundAmountCents: 2000, providerRefundStatus: "succeeded", stripeRefundId: "re_1" })], []],
    ["a pending full refund", [card({ refundStatus: "pending_stripe", refundAmountCents: 5000, providerRefundStatus: "pending", stripeRefundId: "re_1" })], []],
    ["one part returned and the other still pending", [returned(3000)], [row("paid_cash", 2000, { quotedAmountCents: 5000 }), row("refund_in_flight", 2000, { pendingCents: 2000 })]],
    ["a refund that failed at Stripe and needs review", [card({ refundStatus: "failed", refundAmountCents: 5000, providerRefundStatus: "failed", stripeRefundId: "re_1" })], []],
    ["a returned fee, which says nothing about the treatment", [returned(5000, { chargeReason: "late_cancellation_fee" })], []],
    ["a returned payment the owner noted as still owed", [returned(5000), returned(5000, { chargeReason: "late_cancellation_fee" })], [row("still_owes", null)]],
  ])("%s keeps Payment not confirmed", (_name, cards, settlements) => {
    expect(shown(cards, settlements).words).toEqual(same("Payment not confirmed"));
  });
  it.each([
    ["a card payment with no bill", [card()], [formRefund(5000)]],
    ["a card payment on a bill", [card({ inBill: true })], [bill(5000), formRefund(5000)]],
    ["a cash payment on a bill", [], [bill(5000), row("paid_cash", 5000), formRefund(5000)]],
    ["card and cash on a bill", [card({ amountCents: 3000, inBill: true })], [bill(5000), row("paid_cash", 2000), formRefund(3000), formRefund(2000)]],
    ["a price reduction of the whole bill", [card({ inBill: true })], [bill(0, { reducedCents: 5000 }), formRefund(5000)]],
    ["a price reduction, then the rest returned", [card({ inBill: true })], [bill(3000, { reducedCents: 2000 }), formRefund(2000), formRefund(3000)]],
    ["a bill payment returned outside the form", [returned(5000, { inBill: true })], [bill(5000)]],
  ])("everything paid was returned, and the label says so: %s", (_name, cards, settlements) => {
    expect(shown(cards, settlements).words).toEqual(same("Refunded in full"));
  });
  it.each([
    ["part of a bill payment", [card({ inBill: true })], [bill(5000), formRefund(2000)]],
    ["part of a payment with no bill", [card()], [formRefund(2000)]],
    ["one of two payments on a bill", [card({ amountCents: 3000, inBill: true })], [bill(5000), row("paid_cash", 2000), formRefund(3000)]],
    ["a fee only, with no treatment money", [card({ chargeReason: "late_cancellation_fee" })], [formRefund(5000, { refundOf: "fee" })]],
  ])("the refund form returning %s stays Paid", (_name, cards, settlements) => {
    expect(shown(cards, settlements).words).toEqual(["Paid", undefined, "Paid"]);
  });
  it("a form refund still pending keeps Payment not confirmed", () => {
    expect(shown([card({ inBill: true })], [bill(5000), row("refund_in_flight", 5000, { pendingCents: 5000 })]).words).toEqual(same("Payment not confirmed"));
  });
  it("a bill left unpaid after an earlier card payment was returned stays Not paid", () => {
    const { words, document } = shown([returned(5000, { inBill: false })], [bill(5000)]);
    expect(words).toEqual(same("Not paid"));
    expect(document.balanceDue).toEqual({ kind: "established", cents: 5000 });
  });
  it("a waived part counts towards the whole fee", () => {
    expect(shown([returned(3000)], [row("waived", 2000, { quotedAmountCents: 5000 })]).words).toEqual(same("Refunded in full"));
    expect(shown([returned(3000)], [row("waived", 1000, { quotedAmountCents: 5000 })]).words).toEqual(same("Payment not confirmed"));
  });
  it("a fee that was only waived stays Waived or refunded", () => {
    expect(shown([], [row("waived", 5000, { quotedAmountCents: 5000 })]).words).toEqual(same("Waived or refunded"));
  });
  it("the label is neutral, and other labels keep their colour", () => {
    for (const s of [shown([returned(5000)]), shown([card({ inBill: true })], [bill(5000), formRefund(5000)])]) {
      expect(s.pillClass).toContain(PILL_TONE.neutral);
      expect(s.billingTone).toBe("neutral");
    }
    const partial = shown([returned(3000)], [row("paid_cash", 2000, { quotedAmountCents: 5000 })]);
    expect([partial.pillClass?.includes(PILL_TONE.warning), partial.billingTone]).toEqual([true, "warning"]);
    const paid = shown([card()]);
    expect([paid.pillClass?.includes(PILL_TONE.success), paid.billingTone]).toEqual([true, "success"]);
  });
  it("a statement with only a full refund has nothing still being confirmed", () => {
    for (const page of shown([returned(5000)]).pages) {
      expect(page).not.toContain(STILL_CONFIRMING);
      expect(page).not.toContain(AWAITING);
      expect(page).not.toContain("what is still owed is not confirmed");
      expect(page).toContain(REFUNDED_LINE);
      expect(page).toContain("Balance due is not shown yet.");
    }
  });
  it("another visit that really is unconfirmed still shows both sentences and counts alone", () => {
    const { pages, document } = shown([returned(5000), returned(3000, { appointmentId: "a2" })], [row("paid_cash", 2000, { appointmentId: "a2", quotedAmountCents: 5000 })]);
    for (const page of pages) {
      expect(page).toContain(STILL_CONFIRMING);
      expect(page).toContain(`1 visit ${AWAITING}`);
      expect(page).toContain(REFUNDED_LINE);
      expect(page).toContain("Nov 4, 2026 · $50.00 CAD agreed fee · A refund was recorded; what is still owed is not confirmed");
    }
    expect(document.awaiting.map((a) => a.appointmentId)).toEqual(["a1", "a2"]);
  });
  it("a refund that failed before Stripe took it leaves the visit Paid", () => {
    expect(shown([card({ refundStatus: "failed", refundAmountCents: 5000 })]).words).toEqual(["Paid", undefined, "Paid"]);
  });
});
