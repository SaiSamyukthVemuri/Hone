// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), refundExternalPaymentAction: vi.fn(), runSplitCardPaymentAction: vi.fn(), confirmTransferAction: vi.fn(),
  sendSplitCardReceiptAction: vi.fn(), refundCardPaymentAction: vi.fn(), voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(), resolveRefundReviewAction: vi.fn(),
}));
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, type LedgerCard, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { SplitState } from "@/app/(app)/visit-payment-actions";

// Sam, 17 Dec 2026 (#2301): on a split-payment visit, a prepared card charge
// that expired unsent shows as Expired, offers no charge action, and offers a
// fresh preparation instead; it no longer holds the visit's card amount.
const prepared = (over: Partial<LedgerCard> = {}): LedgerCard => ({
  kind: "card", id: "c1", amountCents: 10000, status: "ready", at: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(), platformFeeCents: null, ...over,
});
const ledger = (cards: LedgerCard[]): VisitLedger => ({
  bill: { id: "b1", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-15T00:00:00Z" },
  cards, externals: [], refunds: [], studioLive: true, cardAssumesLive: true,
});
let root: Root | null = null; let host: HTMLElement | null = null;
const mount = (l: VisitLedger) => {
  const state: SplitState = { ledger: l, balance: visitBalance(l) };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "cad", state, onChanged: () => {} })));
};
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });
const history = () => host!.querySelector('[data-testid="split-history"]')?.textContent ?? "";
const prepareLink = () => [...host!.querySelectorAll("a")].find((a) => a.textContent === "Prepare a new charge");

describe("an expired prepared card charge on a split-payment visit", () => {
  it("shows Expired, offers no charge or cancel action on it, and offers Prepare a new charge", () => {
    mount(ledger([prepared({ expired: true })]));
    expect(history()).toContain("Expired");
    expect(history()).not.toContain("Prepared, not charged");
    expect(host!.querySelector('[data-testid="split-cancel-attempt"]')).toBeNull();
    expect(prepareLink()?.getAttribute("href")).toBe("#split-add-payment");
    expect(host!.querySelector("#split-add-payment")).not.toBeNull();
  });
  it("no longer holds the card amount, so the visit can take a new card payment", () => {
    expect(visitBalance(ledger([prepared({ expired: true })]))?.cardCollectableCents).toBe(10000);
  });
  it("a prepared charge that has not expired still holds the amount and can be cancelled (control)", () => {
    mount(ledger([prepared({ at: new Date().toISOString() })]));
    expect(history()).toContain("Prepared, not charged");
    expect(host!.querySelector('[data-testid="split-cancel-attempt"]')).not.toBeNull();
    expect(prepareLink()).toBeUndefined();
    expect(visitBalance(ledger([prepared({ at: new Date().toISOString() })]))?.cardCollectableCents).toBe(0);
  });
});
