// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import type { CheckoutMethod } from "@/components/checkout-method-picker";
import { NO_CARD_ON_FILE_REASON, type SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
const { record, waive, finishWaive, refresh, getContext } = vi.hoisted(() => ({ record: vi.fn(), waive: vi.fn(), finishWaive: vi.fn(), refresh: vi.fn(), getContext: vi.fn() }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getQuickCheckoutContextAction: getContext }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: vi.fn(),
  sendPaymentChargeReceiptAction: vi.fn(), refundPaymentChargeAttemptAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: record,
  waiveAppointmentFeeAction: waive,
  finishVisitAndWaiveFeeAction: finishWaive,
  supersedeAppointmentSettlementAction: vi.fn(),
}));
const prepare = vi.fn(async () => { throw new Error("Unexpected Stripe call"); });
const common = {
  session: { id: "visit", modality: "electrolysis", startedAt: "2026-01-01T10:00:00Z", endedAt: null, pricePaidCents: null },
  appointment: { id: "appointment", startsAt: null, status: "completed" },
  client: { id: "client", name: "Test Client" }, existingAttempts: [],
};
const cardless: SessionPaymentEligibility = { ...common, eligible: false, jurisdiction: { country: "CA", currency: "cad" }, blockingReasons: [NO_CARD_ON_FILE_REASON], card: null, cardAuthorization: null };
const eligible: SessionPaymentEligibility = {
  ...common, eligible: true, card: { id: "card", brand: "Visa", last4: "4242", expMonth: 6, expYear: 2030 },
  cardAuthorization: { signedAt: "2026-01-01T10:00:00Z", signatureId: "sig", templateVersion: 1 },
  stripeAccountId: "account", stripeCustomerId: "customer", stripePaymentMethodId: "method", jurisdiction: { country: "CA", currency: "cad" },
};
let host: HTMLDivElement;
let root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  record.mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
async function show(eligibility: SessionPaymentEligibility, initialMethod?: CheckoutMethod, overrides?: Partial<ComponentProps<typeof SessionPaymentPrepareCard>>) {
  await act(async () => root.render(createElement(SessionPaymentPrepareCard, {
    sessionId: "visit", appointmentId: "appointment", clientId: "client", isOwner: true, eligibility, initialMethod,
    amountResult: { kind: "resolved", amountCents: 9000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
    settlementQuotedAmountCents: 9000, canRecordSettlement: true,
    prepareAction: prepare, executeAction: prepare, sendReceiptAction: prepare, refundAction: prepare, ...overrides,
  })));
}
function control<T extends HTMLElement>(id: string): T {
  const element = host.querySelector<T>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`Missing ${id}`);
  return element;
}
async function click(id: string) { await act(async () => control<HTMLButtonElement>(id).click()); }
async function enter(id: string, value: string) {
  const input = control<HTMLInputElement>(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
describe("checkout method selection in the actual session payment card", () => {
  it("shows the pre-tax fee and updated Stripe total before preparing a charge", async () => {
    await show(eligible, "stripe", { saleTax: { kind: "taxed", label: "HST", rateMilliPct: 13000 } });
    expect(control("final-charge-input").getAttribute("aria-label")).toBe("Fee before tax in Canadian dollars");
    expect(control("checkout-tax-breakdown").textContent).toContain("Card total$101.70 CAD");
    await enter("final-charge-input", "80.00");
    const summary = control("checkout-tax-breakdown").textContent;
    expect(summary).toContain("Subtotal$80.00 CAD");
    expect(summary).toContain("HST$10.40 CAD");
    expect(summary).toContain("Card total$90.40 CAD");
    await enter("final-charge-input", "");
    expect(host.querySelector('[data-testid="checkout-tax-breakdown"]')).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });
  it.each(["paid_e_transfer", "paid_cash", "paid_other_external"] as const)("records the confirmed %s amount without a card or Stripe call", async method => {
    await show(cardless, method);
    const choices = [...host.querySelectorAll<HTMLButtonElement>("fieldset button")];
    expect(choices.map(button => button.textContent)).toEqual(["Stripe", "E-transfer", "Cash", "Other external", "Still owes", "Waive fee"]);
    expect(choices.filter(button => button.disabled).map(button => button.textContent)).toEqual(["Stripe"]);
    expect(host.querySelector('a[href*="tab=messages"]')).toBeNull();
    expect(control(`settlement-open-${method}`).getAttribute("aria-pressed")).toBe("true");
    expect(control(`settlement-confirm-${method}`).textContent).toBe("Confirm payment · $90.00 CAD");
    await enter("settlement-amount", "78.25");
    expect(control(`settlement-confirm-${method}`).textContent).toBe("Confirm payment · $78.25 CAD");
    expect(record).not.toHaveBeenCalled();
    await click(`settlement-confirm-${method}`);
    expect(record).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(record.mock.calls[0][0].entries())).toMatchObject({ appointment_id: "appointment", method, amount_cents: "7825" });
    expect(waive).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("choosing and leaving an external method preserves the edited Stripe final charge", async () => {
    await show(eligible);
    expect(control("settlement-open-stripe").getAttribute("aria-pressed")).toBe("true");
    await enter("final-charge-input", "75.50");
    await click("settlement-open-paid_cash");
    expect(control("final-charge-input").closest("[hidden]")).not.toBeNull();
    expect(control("settlement-confirm-paid_cash").textContent).toBe("Confirm payment · $75.50 CAD");
    await click("settlement-open-stripe");
    expect(control("final-charge-input").closest("[hidden]")).toBeNull();
    expect(control<HTMLInputElement>("final-charge-input").value).toBe("75.50");
    expect(host.textContent).toContain("Checkout with Stripe");
    expect(record).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("applies one adjusted fee across tenders and submits only the cash actually received", async () => {
    await show(eligible);
    await enter("final-charge-input", "75.50");
    await enter("adjustment-reason-input", "Client discount");
    await click("settlement-open-paid_cash");
    expect(control<HTMLInputElement>("checkout-fee-reason").value).toBe("Client discount");
    await enter("settlement-amount", "50.25");
    expect(host.textContent).toContain("Balance remaining $25.25 CAD");
    await click("settlement-open-stripe");
    expect(control<HTMLInputElement>("final-charge-input").value).toBe("75.50");
    await click("settlement-open-paid_e_transfer");
    expect(control("settlement-confirm-paid_e_transfer").textContent).toBe("Confirm payment · $50.25 CAD");
    expect(record).not.toHaveBeenCalled();
    await click("settlement-confirm-paid_e_transfer");
    expect(Object.fromEntries(record.mock.calls[0][0])).toEqual({
      appointment_id: "appointment", method: "paid_e_transfer", amount_cents: "5025",
      reference_fee_cents: "9000", final_fee_cents: "7550", fee_adjustment_reason: "Client discount",
    });
    expect(prepare).not.toHaveBeenCalled();
  });
  it.each(["paid_cash", "stripe"] as const)("confirms a reduced-to-zero fee as a waiver through %s", async method => {
    waive.mockResolvedValueOnce({ok: true});
    await show(eligible, method, {initialFeeDraft: {
      referenceCents: 9000, finalFee: "0", received: null, reason: "Studio waived this visit",
    }});
    const confirm = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(el => el.textContent === "Record waiver");
    expect(confirm).toBeTruthy();
    await act(async () => confirm!.click());
    expect(waive).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(waive.mock.calls[0][0])).toMatchObject({
      appointment_id: "appointment", amount_cents: "9000", reference_fee_cents: "9000",
      final_fee_cents: "0", fee_adjustment_reason: "Studio waived this visit",
    });
    expect(record).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it.each([cardless, eligible])("waives an entire booked fee in the session checkout without a second confirmation", async eligibility => {
    waive.mockResolvedValue({ ok: true, code: "recorded" });
    await show(eligibility);
    await click("settlement-open-waived");
    expect(host.textContent).toContain("Amount due$0.00 CAD");
    expect(host.querySelector('[data-testid="settlement-note"]')).toBeNull();
    expect(host.querySelector('[data-testid="settlement-amount"]')).toBeNull();
    expect(control("settlement-confirm-waived").textContent).toBe("Record waiver");
    await click("settlement-confirm-waived");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Enter a reason");
    expect(waive).not.toHaveBeenCalled();
    await enter("checkout-fee-reason", "\u200B");
    await click("settlement-confirm-waived");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Enter a reason");
    expect(waive).not.toHaveBeenCalled();
    await enter("checkout-fee-reason", "Courtesy");
    await click("settlement-confirm-waived");
    expect(Object.fromEntries(waive.mock.calls[0][0])).toEqual({
      appointment_id: "appointment", amount_cents: "9000", reference_fee_cents: "9000",
      final_fee_cents: "0", fee_adjustment_reason: "Courtesy",
    });
    expect(record).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("a $0.00 final charge records a waiver only with a reason in words", async () => {
    waive.mockResolvedValue({ ok: true, code: "recorded" });
    await show(eligible, "stripe");
    await enter("final-charge-input", "0.00");
    await enter("adjustment-reason-input", "\u2800");
    const submit = () => [...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent === "Record waiver")!;
    await act(async () => submit().click());
    expect(host.textContent).toContain("Enter a reason for the fee waiver.");
    expect(waive).not.toHaveBeenCalled();
    await enter("adjustment-reason-input", "Courtesy");
    await act(async () => submit().click());
    expect(Object.fromEntries(waive.mock.calls[0][0])).toMatchObject({ final_fee_cents: "0", fee_adjustment_reason: "Courtesy" });
    expect(prepare).not.toHaveBeenCalled();
  });
  it("leaving the waiver method restores the prior fee without carrying a courtesy reason into card checkout", async () => {
    await show(eligible);
    await enter("final-charge-input", "75.50");
    await enter("adjustment-reason-input", "Agreed rate");
    await click("settlement-open-waived");
    await enter("checkout-fee-reason", "Courtesy only");
    await click("settlement-open-stripe");
    expect(control<HTMLInputElement>("final-charge-input").value).toBe("75.50");
    expect(control<HTMLInputElement>("adjustment-reason-input").value).toBe("Agreed rate");
    expect(waive).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("finishes and waives directly in a session for a started, uncompleted visit", async () => {
    finishWaive.mockResolvedValue({ ok: true, message: "Visit completed and fee waived." });
    await show(cardless, undefined, { canFinishAndWaive: true, canRecordSettlement: false });
    await click("settlement-open-waived");
    expect(control("settlement-confirm-waived").textContent).toBe("Finish & waive fee");
    await enter("checkout-fee-reason", "Courtesy");
    await click("settlement-confirm-waived");
    expect(finishWaive).toHaveBeenCalledTimes(1);
    expect(waive).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("quick checkout records a full waiver without a chart or Stripe", async () => {
    getContext.mockResolvedValue({
      ok: false, isOwner: true, clientId: "client", reason: "No treatment session",
      settlement: { appointmentId: "appointment", canRecord: true, settledMethod: null,
        settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: 9000, currency: "usd" },
    });
    waive.mockResolvedValue({ ok: true, code: "recorded" });
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true, onClose: vi.fn() })));
    expect(host.querySelector('a[href*="/sessions/new"]')).not.toBeNull();
    await click("settlement-open-waived");
    expect(host.querySelector('a[href*="/sessions/new"]')).toBeNull();
    expect(host.textContent).toContain("Amount due$0.00 USD");
    await enter("checkout-fee-reason", "Courtesy");
    await click("settlement-confirm-waived");
    expect(waive).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(waive.mock.calls[0][0])).toMatchObject({ final_fee_cents: "0", fee_adjustment_reason: "Courtesy" });
    expect(record).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("discards a completed visit draft when the booked price has changed", async () => {
    getContext.mockResolvedValue({
      ok: false, isOwner: true, clientId: "client", reason: "No treatment session",
      settlement: { appointmentId: "appointment", canRecord: true, settledMethod: null,
        settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: 10000, currency: "cad" },
    });
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true,
      initialMethod: "paid_cash", initialFeeDraft: {referenceCents: 9000, finalFee: "75.50", received: "50.25", reason: "Discount"},
      onClose: vi.fn(),
    })));
    expect(host.textContent).toContain("The booked fee changed");
    expect(control("settlement-confirm-paid_cash").textContent).toBe("Confirm payment · $100.00 CAD");
    expect(record).not.toHaveBeenCalled();
  });
  it("opens a saved card for the recorded outstanding fee and retains the original pricing authority", async () => {
    await show(eligible, "stripe", {
      settledMethod: "still_owes", settledId: "outcome", settledAmountCents: 7550, settledQuotedCents: 7550,
    });
    expect(control<HTMLInputElement>("final-charge-input").value).toBe("75.50");
    expect(host.querySelector<HTMLInputElement>('input[name="expected_amount_cents"]')?.value).toBe("9000");
    expect(control<HTMLInputElement>("adjustment-reason-input").value).toBe("Collect recorded outstanding balance");
    expect(prepare).not.toHaveBeenCalled();
  });
  it("opens a saved card for a taxed outstanding balance at its pre-tax subtotal, so the charge taxes it once", async () => {
    await show(eligible, "stripe", {
      amountResult: { kind: "resolved", amountCents: 8000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
      settlementQuotedAmountCents: 8000, saleTax: { kind: "taxed", label: "HST", rateMilliPct: 10000 },
      settledMethod: "still_owes", settledId: "outcome", settledAmountCents: 8800, settledQuotedCents: 8000, settledSubtotalCents: 8000,
    });
    expect(control<HTMLInputElement>("final-charge-input").value).toBe("80.00");
    expect(host.querySelector('[data-testid="adjustment-reason-input"]')).toBeNull();
    expect(control("checkout-tax-breakdown").textContent).toBe("Subtotal$80.00 CADHST$8.00 CADCard total$88.00 CAD");
    expect(prepare).not.toHaveBeenCalled();
    const prepareOnce = vi.fn<(fd: FormData) => Promise<{ ok: true; attemptId: string }>>(async () => ({ ok: true, attemptId: "attempt" }));
    await show(eligible, "stripe", {
      amountResult: { kind: "resolved", amountCents: 8000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null },
      settlementQuotedAmountCents: 8000, saleTax: { kind: "taxed", label: "HST", rateMilliPct: 10000 }, prepareAction: prepareOnce,
      settledMethod: "still_owes", settledId: "outcome", settledAmountCents: 8800, settledQuotedCents: 8000, settledSubtotalCents: 8000,
    });
    const formEl = control<HTMLInputElement>("final-charge-input").form!;
    await act(async () => { formEl.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(prepareOnce).toHaveBeenCalledTimes(1);
    expect(prepareOnce.mock.calls[0][0].get("final_amount_dollars")).toBe("80.00");
    expect(prepareOnce.mock.calls[0][0].get("adjustment_reason") ?? "").toBe("");
  });
  it("defaults cardless owners to e-transfer and keeps a completed $0 visit out of collection", async () => {
    await show(cardless);
    expect(control("settlement-open-paid_e_transfer").getAttribute("aria-pressed")).toBe("true");
    await show(cardless, "paid_e_transfer", {
      settlementQuotedAmountCents: 0,
      amountResult: { kind: "free", serviceName: "Consultation", durationMinutes: 15 },
    });
    expect(host.textContent).toContain("No payment due");
    expect(host.querySelector("fieldset button")).toBeNull();
    expect(host.querySelector('[data-testid="settlement-confirm-paid_e_transfer"]')).toBeNull();
  });
  it.each(["paid_cash", "waived"] as const)("does not offer another Stripe charge after %s is recorded", async method => {
    await show(eligible, "stripe", { settledMethod: method, settledAmountCents: 9000 });
    expect(control("appointment-settlement-recorded")).toBeTruthy();
    expect(host.textContent).not.toContain("Checkout with Stripe");
    expect(host.querySelector("fieldset button")).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("quick checkout keeps the selected external method for a completed appointment without a session", async () => {
    getContext.mockResolvedValue({
      ok: false, isOwner: true, clientId: "client", reason: "No treatment session for this appointment yet.",
      settlement: { appointmentId: "appointment", canRecord: true, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: 9000, currency: "usd" },
    });
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true, initialMethod: "paid_cash", onClose: vi.fn() })));
    expect(getContext).toHaveBeenCalledWith("appointment");
    expect(control<HTMLButtonElement>("settlement-open-stripe").disabled).toBe(true);
    expect(control("settlement-open-paid_cash").getAttribute("aria-pressed")).toBe("true");
    expect(control("settlement-confirm-paid_cash").textContent).toBe("Confirm payment · $90.00 USD");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/clients/client/sessions/new?appointment_id=appointment");
    expect(record).not.toHaveBeenCalled();
  });
  it("can recheck a failed chart lookup without creating a chart or recording payment", async () => {
    getContext.mockResolvedValueOnce({ ok: false, isOwner: true, clientId: "client", reason: "Could not verify chart", settlement: null, retryable: true });
    getContext.mockResolvedValueOnce({ ok: false, isOwner: true, clientId: "client", reason: "No treatment session",
      settlement: { appointmentId: "appointment", canRecord: true, settledMethod: null, quotedAmountCents: 9000, currency: "cad" } });
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true, onClose: vi.fn() })));
    expect(host.querySelector("a, fieldset")).toBeNull();
    const retry = [...host.querySelectorAll("button")].find(b => b.textContent === "Retry checkout");
    expect(retry).toBeTruthy();
    await act(async () => retry!.click());
    expect(getContext).toHaveBeenCalledTimes(2);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/clients/client/sessions/new?appointment_id=appointment");
    expect(record).not.toHaveBeenCalled();
  });
  it.each([
    { quotedAmountCents: 0, canRecord: true, settledMethod: null },
    { quotedAmountCents: 9000, canRecord: false, settledMethod: null },
    { quotedAmountCents: 9000, canRecord: true, settledMethod: "paid_cash" },
  ])("offers no chart-for-checkout shortcut for a free, incomplete or settled visit (%j)", async state => {
    getContext.mockResolvedValue({ ok: false, isOwner: true, clientId: "client", reason: "No treatment session",
      settlement: { appointmentId: "appointment", settledId: null, settledAmountCents: null, settledQuotedCents: null, ...state } });
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true, onClose: vi.fn() })));
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/clients/client?tab=sessions");
  });
});
