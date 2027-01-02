// @vitest-environment jsdom
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCheckoutControls } from "@/components/load-checkout-controls";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const APPT = "22222222-2222-4222-8222-222222222222";
const S = { splitEnabled: true, attempt: {} as Record<string, unknown>, starts: [] as Record<string, string>[] };
const attempt = (over: Record<string, unknown> = {}) => ({
  id: "att-1", status: "succeeded", amountCents: 9000, currency: "usd", createdAt: "2026-12-07T10:00:00Z", stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1",
  chargedAt: "2026-12-07T10:00:00Z", failedAt: null, failureCode: null, failureMessageSafe: null, receiptStatus: null, receiptSentAt: null, receiptEmailTo: null,
  receiptFailureCode: null, receiptFailureMessageSafe: null, refundStatus: "succeeded", stripeRefundStatus: "succeeded", refundAmountCents: 9000,
  refundedAt: "2026-12-07T11:00:00Z", stripeRefundId: "re_1", cumulativeFullRefundVerified: true, refundFailureCode: null, refundFailureMessageSafe: null, ...over,
});
const newBill = { id: "bill-1", totalCents: 6000, currency: "usd", referenceFeeCents: 9000, feeAdjustmentReason: "session ran short", createdAt: "2026-12-07T12:00:00Z" };

vi.mock("next/link", () => ({ default: (p: { href: string; children: unknown }) => createElement("a", { href: p.href }, p.children as never) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: vi.fn(), sendPaymentChargeReceiptAction: vi.fn(),
  refundPaymentChargeAttemptAction: vi.fn(), cancelReadySessionPaymentAction: vi.fn(),
}));
vi.mock("@/app/(app)/quick-checkout-actions", async () => ({
  loadQuickCheckoutAction: (await import("./helpers/checkout-load")).checkoutLoad(() => ({
    ok: true, sessionId: "sess-1", clientId: "client-1", clientName: "Synthetic client",
    appointment: { id: APPT, status: "completed", startsAt: null, serviceName: null },
    eligibility: { eligible: false, blockingReasons: ["already charged"], session: null, appointment: null, client: null, card: null, cardAuthorization: null, existingAttempts: [S.attempt] },
    amountResult: null,
    settlement: { appointmentId: APPT, canRecord: true, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: 9000, currency: "usd" },
    isOwner: true,
  }), () => ({ enabled: S.splitEnabled, state: null })),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  startSplitBillAction: vi.fn(async (fd: FormData) => {
    S.starts.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
    return { ok: true, code: "created", note: { tone: "ok", message: "created" }, state: { ledger: { bill: newBill, cards: [], externals: [], refunds: [] }, balance: null } };
  }),
}));
vi.mock("@/components/session-payment-prepare-card", () => ({ SessionPaymentPrepareCard: () => createElement("div", { "data-testid": "prepare-card" }) }));
vi.mock("@/components/appointment-settlement-controls", () => ({ AppointmentSettlementControls: () => null }));
vi.mock("@/components/split-visit-payments", () => ({ SplitVisitPayments: () => createElement("div", { "data-testid": "split-visit-payments" }) }));

import { QuickCheckoutModal } from "@/components/quick-checkout-modal";

let root: Root | null = null;
let host: HTMLElement | null = null;
const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); }); };
async function mount() {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(createElement(QuickCheckoutModal, { appointmentId: APPT, open: true, onClose: () => undefined })));
  await flush();
}
const q = (id: string) => host!.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
beforeAll(async () => { await loadCheckoutControls(); });
beforeEach(() => { S.splitEnabled = true; S.attempt = attempt(); S.starts = []; });
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe("HON-206 slice 2: charge again after a full refund (quick checkout)", () => {
  it("offers a new charge on a fully refunded visit and starts a bill at the corrected fee with its reason", async () => {
    await mount();
    expect(q("split-offer")).toBeNull();
    const offer = q("charge-again-offer");
    expect(offer?.textContent).toContain("refunded in full");
    type(offer!.querySelector('[data-testid="checkout-final-fee"]') as HTMLInputElement, "60");
    type(offer!.querySelector('[data-testid="checkout-fee-reason"]') as HTMLInputElement, "session ran short");
    await act(async () => { (q("charge-again-start") as HTMLButtonElement).click(); });
    await flush();
    expect(S.starts).toEqual([{ appointment_id: APPT, reference_fee_cents: "9000", final_amount_dollars: "60.00", adjustment_reason: "session ran short" }]);
    expect(q("split-visit-payments")).not.toBeNull();
    expect(q("charge-again-offer")).toBeNull();
  });
  it("refuses a changed fee with no reason, and starts nothing", async () => {
    await mount();
    type(q("charge-again-offer")!.querySelector('[data-testid="checkout-final-fee"]') as HTMLInputElement, "60");
    await act(async () => { (q("charge-again-start") as HTMLButtonElement).click(); });
    expect(S.starts).toEqual([]);
    expect(q("charge-again-note")?.textContent).toMatch(/reason/i);
  });
  it("offers nothing while split payments is off for the studio", async () => {
    S.splitEnabled = false;
    await mount();
    expect(q("prepare-card")).not.toBeNull();
    expect(q("charge-again-offer")).toBeNull();
    expect(q("split-offer")).toBeNull();
  });
  it("offers nothing on a partly refunded or unconfirmed refund", async () => {
    S.attempt = attempt({ refundAmountCents: 3000, cumulativeFullRefundVerified: false });
    await mount();
    expect(q("charge-again-offer")).toBeNull();
    act(() => root?.unmount()); host?.remove();
    S.attempt = attempt({ refundStatus: "pending_stripe", stripeRefundStatus: "pending", cumulativeFullRefundVerified: false });
    await mount();
    expect(q("charge-again-offer")).toBeNull();
  });
});
