// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import type { ChargeReceiptNews, SessionPaymentEligibility, SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(),
}));

type Receipt = Partial<Pick<SessionPaymentExistingAttemptSummary, "receiptStatus" | "receiptEmailTo" | "receiptFailureCode" | "receiptFailureMessageSafe">>;
const attempt = (status: "ready" | "succeeded", receipt: Receipt = {}, id = "attempt-1"): SessionPaymentExistingAttemptSummary => ({
  id, status, amountCents: 12000, currency: "cad", createdAt: "2026-12-01T10:00:00Z",
  stripePaymentIntentId: status === "ready" ? null : "pi_1", stripeChargeId: status === "ready" ? null : "ch_1", chargedAt: status === "ready" ? null : "2026-12-01T10:01:00Z",
  failedAt: null, failureCode: null, failureMessageSafe: null,
  receiptStatus: null, receiptSentAt: null, receiptEmailTo: null, receiptFailureCode: null, receiptFailureMessageSafe: null,
  refundStatus: null, stripeRefundStatus: null, refundAmountCents: null, refundedAt: null, stripeRefundId: null,
  cumulativeFullRefundVerified: false, refundFailureCode: null, refundFailureMessageSafe: null, ...receipt,
});
const eligibility = (a: SessionPaymentExistingAttemptSummary): SessionPaymentEligibility => ({
  eligible: true,
  session: { id: "visit", modality: "electrolysis", startedAt: "2026-12-01T09:00:00Z", endedAt: null, pricePaidCents: null },
  appointment: { id: "appointment", startsAt: null, status: "completed" },
  client: { id: "client", name: "Test Client" },
  card: { id: "card", brand: "Visa", last4: "4242", expMonth: 6, expYear: 2030 },
  cardAuthorization: { signedAt: "2026-01-01T10:00:00Z", signatureId: "sig", templateVersion: 1 },
  stripeAccountId: "account", stripeCustomerId: "customer", stripePaymentMethodId: "method",
  jurisdiction: { country: "CA", currency: "cad" }, existingAttempts: [a],
});

let host: HTMLDivElement;
let root: Root;
let settle: (news: ChargeReceiptNews) => void;
let drop: (e: unknown) => void;
const unused = vi.fn(async () => { throw new Error("Unexpected call"); });
const sendReceiptAction = vi.fn(async () => ({ ok: true as const, outcome: "sent" as const, emailTo: "client@example.com" }));
const onSettlementRecorded = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

const executeAction = vi.fn(async () => ({
  ok: true as const, outcome: "succeeded" as const, stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1",
  receipt: new Promise<ChargeReceiptNews>((resolve, reject) => { settle = resolve; drop = reject; }),
}));
async function show(a: SessionPaymentExistingAttemptSummary) {
  await act(async () => root.render(createElement(SessionPaymentPrepareCard, {
    sessionId: "visit", clientId: "client", isOwner: true, appointmentId: null, eligibility: eligibility(a),
    amountResult: { kind: "resolved", amountCents: 12000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
    settlementQuotedAmountCents: 12000, canRecordSettlement: true, onSettlementRecorded,
    prepareAction: unused, executeAction, sendReceiptAction, refundAction: unused,
  } as ComponentProps<typeof SessionPaymentPrepareCard>)));
}
const button = (re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent?.trim() ?? ""));
async function click(re: RegExp) {
  const b = button(re);
  if (!b) throw new Error(`Missing button ${re}`);
  await act(async () => { b.click(); });
}
const text = () => host.textContent ?? "";
async function charge(redraw: Receipt = {}) {
  await show(attempt("ready"));
  await click(/^Run charge$/);
  await act(async () => { vi.advanceTimersByTime(750); });
  await click(/^Confirm card charge/);
  await show(attempt("succeeded", redraw));
}

describe("after a charge, the payment shows first and the receipt follows", () => {
  it.each([["not claimed yet", {}], ["already sending", { receiptStatus: "sending" }]])(
    "shows Paid while the receipt is on its way, without saying it was sent (%s)", async (_l, redraw) => {
      await charge(redraw);
      expect(text()).toContain("Paid");
      expect(text()).toContain("Sending receipt…");
      expect(text()).not.toContain("Receipt sent");
      expect(button(/^Send receipt$/)).toBeUndefined();
    });

  it("says the receipt was sent once it was, with no second page load", async () => {
    await charge();
    await act(async () => settle({ state: "sent", emailTo: "client@example.com" }));
    expect(text()).toContain("Receipt sent to c•••••@example.com");
    expect(text()).not.toContain("Sending receipt…");
    expect(button(/^Send receipt$/)).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says why it was not sent, offers Send receipt, and asks for the saved state", async () => {
    await charge();
    await act(async () => settle({ state: "not_sent", message: "Client has no email on file. Add one before sending the receipt." }));
    expect(text()).toContain("Client has no email on file. Add one before sending the receipt.");
    expect(text()).not.toContain("Receipt sent");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onSettlementRecorded).toHaveBeenCalledTimes(1);
    await click(/^Send receipt$/);
    expect(sendReceiptAction).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Receipt sent to");
    expect(text()).not.toContain("Client has no email on file");
  });

  it("a saved failure replaces the live message, so the reason shows once", async () => {
    await charge();
    await act(async () => settle({ state: "not_sent", message: "Receipt email failed and cannot be retried automatically." }));
    await show(attempt("succeeded", { receiptStatus: "failed", receiptFailureCode: "send_failed", receiptFailureMessageSafe: "rejected" }));
    expect(text()).toContain("Receipt send failed.");
    expect(text()).not.toContain("cannot be retried automatically");
    expect(button(/^Send receipt$/)).toBeDefined();
  });

  it.each([
    ["delivery is unknown", () => settle({ state: "unknown" })],
    ["the connection drops first", () => drop(new Error("Connection closed."))],
  ])("keeps the unconfirmed state when %s", async (_l, end) => {
    await charge();
    await act(async () => end());
    expect(text()).toContain("A receipt send is in flight. Refresh to see the latest state.");
    expect(text()).not.toContain("Receipt sent");
    expect(button(/^Send receipt$/)).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("offers Send receipt once the saved state shows that no send was started", async () => {
    await charge();
    await act(async () => settle({ state: "unknown" }));
    await show(attempt("succeeded"));
    expect(text()).not.toContain("in flight");
    expect(button(/^Send receipt$/)).toBeDefined();
  });

  it("keeps the unconfirmed state while the saved state says a send is running", async () => {
    await charge();
    await act(async () => settle({ state: "unknown" }));
    await show(attempt("succeeded", { receiptStatus: "sending" }));
    expect(text()).toContain("A receipt send is in flight.");
    expect(button(/^Send receipt$/)).toBeUndefined();
  });

  it("stops saying Sending when no result comes, and asks for the saved state", async () => {
    await charge();
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(text()).toContain("Sending receipt…");
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(text()).not.toContain("Sending receipt…");
    expect(text()).toContain("A receipt send is in flight.");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("treats the result of an older server as unconfirmed", async () => {
    await charge();
    await act(async () => settle({ kind: "pending" } as unknown as ChargeReceiptNews));
    expect(text()).toContain("A receipt send is in flight.");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does nothing once the person has left the page", async () => {
    await charge();
    await act(async () => root.render(null));
    await act(async () => settle({ state: "not_sent", message: "Not sent." }));
    expect(refresh).not.toHaveBeenCalled();
    expect(onSettlementRecorded).not.toHaveBeenCalled();
  });

  it("does not show one payment's receipt result on another payment", async () => {
    await charge();
    await act(async () => settle({ state: "sent", emailTo: "client@example.com" }));
    await show(attempt("succeeded", {}, "attempt-2"));
    expect(text()).not.toContain("Receipt sent");
    expect(button(/^Send receipt$/)).toBeDefined();
  });

  it("a page opened later shows only what is saved", async () => {
    await show(attempt("succeeded"));
    expect(text()).not.toContain("Sending receipt…");
    expect(button(/^Send receipt$/)).toBeDefined();
  });
});
