// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pressGuardRest } from "./helpers/press-guard";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import type { SessionPaymentEligibility, SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(),
}));
const NEW_ATTEMPT = "attempt-1";
const unused = vi.fn(async () => { throw new Error("Unexpected call"); });
const attempt = (status: string, amountCents: number): SessionPaymentExistingAttemptSummary => ({
  id: NEW_ATTEMPT, status, amountCents, currency: "cad", createdAt: "2026-12-01T10:00:00Z",
  stripePaymentIntentId: status === "ready" ? null : "pi_1", stripeChargeId: status === "succeeded" ? "ch_1" : null, chargedAt: status === "succeeded" ? "2026-12-01T10:01:00Z" : null,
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
let host: HTMLDivElement;
let root: Root;
const uncaught: unknown[] = [];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  uncaught.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host, { onUncaughtError: (e) => uncaught.push(e) });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
const lostConnection = () => Promise.reject(new TypeError("Failed to fetch"));
async function show(existing: SessionPaymentExistingAttemptSummary, actions: Partial<ComponentProps<typeof SessionPaymentPrepareCard>>) {
  await act(async () => root.render(createElement(SessionPaymentPrepareCard, {
    sessionId: "visit", clientId: "client", isOwner: true, appointmentId: null, eligibility: eligibleWith([existing]),
    amountResult: { kind: "resolved", amountCents: 12000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
    settlementQuotedAmountCents: 12000, canRecordSettlement: true,
    prepareAction: unused, executeAction: unused, sendReceiptAction: unused, refundAction: unused, ...actions,
  })));
}
const button = (re: RegExp) => [...host.querySelectorAll("button")].find(b => re.test(b.textContent?.trim() ?? ""));
async function click(re: RegExp) {
  const b = button(re);
  if (!b) throw new Error(`Missing button ${re}`);
  try {
    await act(async () => { b.click(); });
  } catch (e) {
    uncaught.push(e);
  }
}
const text = () => host.textContent ?? "";

describe("a payment action whose answer never reaches the page", () => {
  it("a charge keeps the card on screen and says the charge may have gone through", async () => {
    vi.useFakeTimers();
    const executeAction = vi.fn(lostConnection);
    await show(attempt("ready", 12000), { executeAction });
    await click(/^Run charge$/);
    await act(async () => { vi.advanceTimersByTime(750); });
    await click(/^Confirm card charge/);
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(uncaught).toEqual([]);
    expect(text()).toContain("The connection dropped before Stripe's answer reached this page.");
    expect(text()).toContain("Refresh to see whether the charge went through before you charge again.");
  });

  it("a refund keeps the card on screen and says the refund may have gone through", async () => {
    const refundAction = vi.fn(lostConnection);
    await show(attempt("succeeded", 12000), { refundAction });
    await click(/^Refund charge$/);
    await pressGuardRest();
    await click(/^Confirm: refund charge/);
    expect(refundAction).toHaveBeenCalledTimes(1);
    expect(uncaught).toEqual([]);
    expect(text()).toContain("The connection dropped before Stripe's answer reached this page.");
    expect(text()).toContain("Refresh to see whether the refund went through before you refund again.");
  });

  it("any other error still reaches the page's error screen", async () => {
    const refundAction = vi.fn(() => Promise.reject(new Error("boom")));
    await show(attempt("succeeded", 12000), { refundAction });
    await click(/^Refund charge$/);
    await pressGuardRest();
    await click(/^Confirm: refund charge/);
    expect(uncaught.map(e => (e as Error).message)).toEqual(["boom"]);
  });
});
