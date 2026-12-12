// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import type { SessionPaymentEligibility, SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(),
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
const preparedNotice = () => host.textContent?.includes("Session payment prepared.") ?? false;
async function enter(id: string, value: string) {
  const input = q<HTMLInputElement>(id);
  if (!input) throw new Error(`Missing ${id}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submitPrepare() {
  const [submit] = buttons("Checkout with Stripe");
  if (!submit) throw new Error("Missing Checkout with Stripe");
  await act(async () => submit.click());
  expect(prepare).toHaveBeenCalledTimes(1);
}

describe("session payment card after its own prepare, in the same view", () => {
  it("(a) a decline brings back the retry form and drops the prepared notice", async () => {
    props = { appointmentId: null };
    await show([]);
    await submitPrepare();
    expect(preparedNotice()).toBe(true);
    await show([attempt("ready", 12000)]);
    await show([attempt("failed", 12000)]);
    expect(preparedNotice()).toBe(false);
    expect(visibleFinalCharge()).not.toBeNull();
    expect(buttons("Checkout with Stripe")).toHaveLength(1);
  });

  it.each(["ready", "pending_stripe"] as const)(
    "(b) while the attempt is %s there is no retry form, no settlement controls and at most one Run charge",
    async status => {
      props = { appointmentId: "appointment" };
      await show([]);
      expect(q("appointment-settlement-controls")).not.toBeNull();
      await submitPrepare();
      const offered = () => ({
        retryForm: finalCharge() !== null,
        checkout: buttons("Checkout with Stripe").length,
        settlement: q("appointment-settlement-controls") !== null,
        runCharge: buttons("Run charge").length,
      });
      expect(offered()).toEqual({ retryForm: false, checkout: 0, settlement: false, runCharge: 0 });
      await show([attempt(status, 12000)]);
      expect(offered()).toEqual({ retryForm: false, checkout: 0, settlement: false, runCharge: status === "ready" ? 1 : 0 });
      expect(preparedNotice()).toBe(false);
    },
  );

  it("(c) the local form keeps a typed $75 through prepare and a decline", async () => {
    props = { appointmentId: null };
    await show([]);
    expect(finalCharge()?.value).toBe("120.00");
    await enter("final-charge-input", "75");
    await enter("adjustment-reason-input", "Client discount");
    await submitPrepare();
    expect(prepare.mock.calls[0][0].get("final_amount_dollars")).toBe("75");
    await show([attempt("ready", 7500)]);
    await show([attempt("failed", 7500)]);
    expect(Number(visibleFinalCharge()?.value).toFixed(2)).toBe("75.00");
    expect(q<HTMLInputElement>("adjustment-reason-input")?.value).toBe("Client discount");
  });

  it("(d) the owner fee-draft path keeps a typed $75 through prepare and a decline", async () => {
    props = { appointmentId: "appointment", initialMethod: "stripe" };
    await show([]);
    await enter("final-charge-input", "75");
    await enter("adjustment-reason-input", "Client discount");
    await submitPrepare();
    expect(prepare.mock.calls[0][0].get("final_amount_dollars")).toBe("75");
    await show([attempt("ready", 7500)]);
    await show([attempt("failed", 7500)]);
    expect(Number(visibleFinalCharge()?.value).toFixed(2)).toBe("75.00");
    expect(q<HTMLInputElement>("adjustment-reason-input")?.value).toBe("Client discount");
  });
});
