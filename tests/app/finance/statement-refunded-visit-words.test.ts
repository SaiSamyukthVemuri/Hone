import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/financials/statements/c1", useSearchParams: () => new URLSearchParams() }));
import { billingViewFromStatement } from "@/app/(app)/clients/[id]/_profile/tabs/billing-data";
import { ClientStatementView } from "@/app/(app)/financials/statements/client-statement-view";
import { StatementPrintView } from "@/app/(app)/financials/statements/statement-print-view";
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
    appointments: [{ id: "a1", clientId: "c1", startsAt: "2026-11-03T15:00:00Z", status: "completed", practitionerId: "p1", serviceId: "s1", durationMinutes: 30 }],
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
  const words = [
    /<span class="inline-block rounded-\[20px\][^"]*">([^<]*)</.exec(screen)?.[1],
    /<span class="block font-medium">([^<]*)</.exec(print)?.[1],
    billingViewFromStatement(document, fmt).rows[0]?.status,
  ];
  return { words, document };
}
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
  it("a refund that failed before Stripe took it leaves the visit Paid", () => {
    expect(shown([card({ refundStatus: "failed", refundAmountCents: 5000 })]).words).toEqual(["Paid", undefined, "Paid"]);
  });
});
