// @vitest-environment jsdom
// HON-215: after the owner undoes a manual outcome, the same card view offers the card charge again.
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import type { SessionPaymentEligibility, SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(), undoSettlementForCardAction: vi.fn(),
}));
const NEW_ATTEMPT = "attempt-new";
const prepare = vi.fn<(fd: FormData) => Promise<{ ok: true; attemptId: string }>>(async () => ({ ok: true, attemptId: NEW_ATTEMPT }));
const unused = vi.fn(async () => { throw new Error("Unexpected call"); });
const attempt = (status: string, amountCents: number): SessionPaymentExistingAttemptSummary => ({
  id: NEW_ATTEMPT, status, amountCents, currency: "cad", createdAt: "2026-12-01T10:00:00Z",
  stripePaymentIntentId: status === "ready" ? null : "pi_1", stripeChargeId: null, chargedAt: null,
  failedAt: status === "failed" ? "2026-12-01T10:01:00Z" : null, failureCode: status === "failed" ? "card_declined" : null, failureMessageSafe: null,
  receiptStatus: null, receiptSentAt: null, receiptEmailTo: null, receiptFailureCode: null, receiptFailureMessageSafe: null,
  refundStatus: null, stripeRefundStatus: null, refundAmountCents: null, refundedAt: null, stripeRefundId: null,
  cumulativeFullRefundVerified: false, refundFailureCode: null, refundFailureMessageSafe: null,
});
const eligibleWith = (existingAttempts: SessionPaymentExistingAttemptSummary[]): SessionPaymentEligibility => ({
  eligible: true,
  session: { id: "visit", modality: "electrolysis", startedAt: "2026-12-01T09:00:00Z", endedAt: null, pricePaidCents: null },
  appointment: { id: "appointment", startsAt: null, status: "completed" },
  client: { id: "client", name: "Test Client" },
  card: { id: "card", brand: "Visa", last4: "4242", expMonth: 6, expYear: 2030 },
  cardAuthorization: { signedAt: "2026-01-01T10:00:00Z", signatureId: "sig", templateVersion: 1 },
  stripeAccountId: "account", stripeCustomerId: "customer", stripePaymentMethodId: "method",
  jurisdiction: { country: "CA", currency: "cad" }, existingAttempts,
});
type Props = Partial<ComponentProps<typeof SessionPaymentPrepareCard>>;
let host: HTMLDivElement;
let root: Root;
let props: Props = {};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
async function show(existingAttempts: SessionPaymentExistingAttemptSummary[]) {
  await act(async () => root.render(createElement(SessionPaymentPrepareCard, {
    sessionId: "visit", clientId: "client", isOwner: true, eligibility: eligibleWith(existingAttempts),
    amountResult: { kind: "resolved", amountCents: 12000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
    settlementQuotedAmountCents: 12000, canRecordSettlement: true,
    prepareAction: prepare, executeAction: unused, sendReceiptAction: unused, refundAction: unused, ...props,
  })));
}
const q = <T extends Element>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const finalCharge = () => q<HTMLInputElement>("final-charge-input");
const visibleFinalCharge = () => { const input = finalCharge(); return input && !input.closest("[hidden]") ? input : null; };
const buttons = (label: string) => [...host.querySelectorAll("button")].filter(b => b.textContent?.trim() === label);
async function submitPrepare() {
  const [submit] = buttons("Checkout with Stripe");
  if (!submit) throw new Error("Missing Checkout with Stripe");
  await act(async () => submit.click());
  expect(prepare).toHaveBeenCalledTimes(1);
}


describe("checkout after an undo (HON-215)", () => {
  const retired = { ...attempt("cancelled", 12000), stripePaymentIntentId: null };
  it("a recorded e-transfer hides the card charge and offers the owner the undo", async () => {
    props = { appointmentId: "appointment", settledMethod: "paid_e_transfer", settledId: "settlement", settledAmountCents: 12000 };
    await show([retired]);
    expect(visibleFinalCharge()).toBeNull();
    expect(buttons("Checkout with Stripe")).toHaveLength(0);
    expect(q("settlement-undo-open")?.textContent).toBe("Undo, charge card instead");
  });
  it("once the outcome is undone, the card charge is offered again despite the attempt that settlement cancelled", async () => {
    props = { appointmentId: "appointment", settledMethod: null, settledId: null, settledAmountCents: null };
    await show([retired]);
    expect(q("settlement-undo-open")).toBeNull();
    expect(buttons("Checkout with Stripe")).toHaveLength(1);
    await submitPrepare();
  });
});
