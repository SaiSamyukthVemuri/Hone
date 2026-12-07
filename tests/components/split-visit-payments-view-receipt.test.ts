// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// HON-140. A split-payment visit's card payments each offer View receipt, which opens the receipt in Hone and sends
// nothing: it is a link, never a call to the send action. Offered whether or not the receipt was sent; absent without a client.
const actions = vi.hoisted(() => ({
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), refundExternalPaymentAction: vi.fn(), runSplitCardPaymentAction: vi.fn(), confirmTransferAction: vi.fn(),
  sendSplitCardReceiptAction: vi.fn(), refundCardPaymentAction: vi.fn(), voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(), resolveRefundReviewAction: vi.fn(),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => actions);
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; children?: unknown; className?: string }) => react.createElement("a", { href: props.href, className: props.className, "data-testid": (props as Record<string, unknown>)["data-testid"] }, props.children as never),
    useLinkStatus: () => ({ pending: false }),
  };
});
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { SplitState } from "@/app/(app)/visit-payment-actions";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const card = (id: string, amountCents: number, over: Record<string, unknown> = {}) =>
  ({ kind: "card" as const, id, amountCents, status: "succeeded", at: "2026-11-27T00:00:00Z", platformFeeCents: null, ...over });
const ledger = (cards: VisitLedger["cards"]): VisitLedger => ({
  bill: { id: "b1", totalCents: 20000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-11-27T00:00:00Z" },
  cards, externals: [], refunds: [], studioLive: true, cardAssumesLive: true,
});
let root: Root | null = null; let host: HTMLElement | null = null;
const mount = (l: VisitLedger, clientId: string | null) => {
  const state: SplitState = { ledger: l, balance: visitBalance(l) };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "cad", state, onChanged: () => {}, clientId })));
};
const links = () => [...host!.querySelectorAll('[data-testid="split-view-receipt"]')] as HTMLAnchorElement[];
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; vi.clearAllMocks(); });

describe("split payments: View receipt (HON-140)", () => {
  it("each succeeded card payment links to its own receipt, sent or not; a failed card has none", () => {
    mount(ledger([card("a1", 12000, { receiptSent: true }), card("a2", 8000), card("a3", 5000, { status: "failed" })]), CLIENT);
    expect(links().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["View receipt for $120.00 CAD card payment", `/clients/${CLIENT}/receipts/a1`],
      ["View receipt for $80.00 CAD card payment", `/clients/${CLIENT}/receipts/a2`],
    ]);
  });
  it("opening it is a navigation, never the send action", () => {
    mount(ledger([card("a2", 8000)]), CLIENT);
    act(() => links()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    expect(actions.sendSplitCardReceiptAction).not.toHaveBeenCalled();
  });
  it("without a client there is no link", () => {
    mount(ledger([card("a1", 12000)]), null);
    expect(links()).toHaveLength(0);
  });
});
