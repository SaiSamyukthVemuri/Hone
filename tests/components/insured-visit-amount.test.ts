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
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";
import type { SplitState } from "@/app/(app)/visit-payment-actions";

const ledger = (paid: number[], insurer = false): VisitLedger => ({
  bill: { id: "b1", totalCents: 20000, currency: "usd", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-24T00:00:00Z" },
  cards: [], externals: paid.map((amountCents, i) => ({ kind: "external" as const, id: `x${i}`, amountCents, method: "paid_cash" as const, state: "confirmed" as const, at: "2026-12-24T00:00:00Z", note: null, ...(insurer ? { insurer: true } : {}) })), refunds: [], studioLive: true, cardAssumesLive: true,
});
let root: Root | null = null; let host: HTMLElement | null = null;
const amount = (paid: number[], insurance: VisitInsurance) => {
  const l = ledger(paid), state: SplitState = { ledger: l, balance: visitBalance(l) };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "usd", country: "US", state, insurance, onChanged: () => {} })));
  return { value: host.querySelector<HTMLInputElement>("#split-add-payment input[inputmode=decimal]")!.value, help: host.querySelector("#split-amount-help")!.textContent };
};
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe("the amount suggested for an insured visit", () => {
  it("is the copay on file, never the full price", () => {
    expect(amount([], { copayCents: 3000 })).toEqual({ value: "30.00", help: "$200.00 USD is still open, including what the insurer may pay. Take only the client's part." });
  });
  it("is empty when no copay is on file", () => expect(amount([], { copayCents: null }).value).toBe(""));
  it("is empty after the copay, so the insurer's part is not suggested as a charge", () => expect(amount([3000], { copayCents: 3000 }).value).toBe(""));
  it("cannot be entered at all when insurance could not be read, and says why", () => {
    const l = ledger([]), state: SplitState = { ledger: l, balance: visitBalance(l) };
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "usd", country: "US", state, insurance: "unreadable", onChanged: () => {} })));
    expect(host.querySelector("#split-add-payment")).toBeNull();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("could not check whether insurance pays part of this visit");
  });
  it("stays the whole balance on a visit without insurance", () => {
    expect(amount([3000], null)).toEqual({ value: "170.00", help: "Up to $170.00 USD can be collected now." });
  });
  it("never offers to refund an insurer's payment here, and names it", () => {
    const l = ledger([15000], true), state: SplitState = { ledger: l, balance: visitBalance(l) };
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "usd", country: "US", state, insurance: { copayCents: null }, onChanged: () => {} })));
    expect(host.querySelector('[data-testid="split-history"]')!.textContent).toContain("Insurer payment");
    expect(host.textContent).not.toContain("Refund or reduce a payment");
  });
});
