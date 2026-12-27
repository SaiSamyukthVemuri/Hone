// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompletedVisitCheckout } from "@/components/completed-visit-checkout";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";

const m = vi.hoisted(() => ({ record: vi.fn(), context: vi.fn(), complete: vi.fn(), refresh: vi.fn(), sound: vi.fn(), quote: vi.fn(), state: vi.fn() }));
vi.mock("next/navigation", () => { const router = { refresh: m.refresh }; return { useRouter: () => router }; });
vi.mock("@/lib/sounds/checkout", () => ({ emitCheckoutComplete: m.sound }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: m.complete }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getDashboardCheckoutQuoteAction: m.quote, getDashboardCheckoutStateAction: m.state, getQuickCheckoutContextAction: m.context, openCheckoutChartAction: vi.fn(),
}));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: m.record, supersedeAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), finishVisitAndWaiveFeeAction: vi.fn(),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }), startSplitBillAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: vi.fn(), sendPaymentChargeReceiptAction: vi.fn(),
  refundPaymentChargeAttemptAction: vi.fn(), cancelReadySessionPaymentAction: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MESSAGE = "Someone else already recorded a payment for this visit: Cash, $90.00 CAD. Your entry was not saved.";
const OPEN = { appointmentId: "visit", canRecord: true, quotedAmountCents: 9000, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, currency: "cad", saleTax: null };
const context = (over: object = {}) => ({
  ok: false, reason: "No chart yet.", clientId: "client", noChart: true, retryable: false, isOwner: true, cardChartOpenable: false, settlement: { ...OPEN, ...over },
});
const PAID = context({ settledMethod: "paid_cash", settledId: "first", settledAmountCents: 9000, settledQuotedCents: 9000 });

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  m.context.mockResolvedValueOnce(context()).mockResolvedValue(PAID);
  m.record.mockResolvedValue({ ok: false, code: "already_settled", message: MESSAGE });
  m.complete.mockResolvedValue({ ok: true });
  m.quote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
  m.state.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "no_card", chartOpenable: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async (element: ReactElement | null) => { await act(async () => { root.render(element); }); await pass(1000); };
const byId = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const click = async (id: string) => { await act(async () => { byId(id)!.click(); }); await pass(1000); };
const alerts = () => [...host.querySelectorAll('[role="alert"]')].map(n => n.textContent);

describe("a second payment entry", () => {
  it("in Checkout on a completed visit: the answer replaces the form, and the page is refreshed when it is closed", async () => {
    await show(createElement(CompletedVisitCheckout, { appointmentId: "visit", onClose }));
    await click("settlement-open-paid_e_transfer");
    await click("confirm-dialog-confirm");
    expect(m.record).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([MESSAGE]);
    expect(byId("confirm-dialog-confirm"), "nothing is left to record").toBeNull();
    expect(byId("settlement-open-paid_cash")).toBeNull();
    expect(m.sound).not.toHaveBeenCalled();
    expect(m.refresh).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await click("confirm-dialog-cancel");
    expect(m.refresh).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("in the Checkout sheet: the recorded payment is shown together with the answer", async () => {
    await show(createElement(QuickCheckoutModal, { appointmentId: "visit", open: true, onClose }));
    await click("settlement-open-paid_e_transfer");
    await click("settlement-confirm-paid_e_transfer");
    expect(m.record).toHaveBeenCalledTimes(1);
    expect(byId("appointment-settlement-recorded")?.textContent).toContain("Paid · cash");
    expect(byId("settlement-error")?.textContent).toBe(MESSAGE);
    expect(m.sound).not.toHaveBeenCalled();
    expect(m.refresh).not.toHaveBeenCalled();
    await show(null);
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });

  it("from the dashboard: no success line, and the answer stands in the sheet that opens", async () => {
    m.context.mockReset().mockResolvedValue(PAID);
    await show(createElement(DashboardCheckoutEntry, {
      appointmentId: "visit", startsAt: new Date(Date.now() - 60_000).toISOString(), status: "confirmed", paymentState: "chargeable", cardOnFile: "no_card", chartOpenable: true,
    } as Parameters<typeof DashboardCheckoutEntry>[0], null));
    await click("mark-appointment-complete");
    await click("settlement-open-paid_cash");
    await click("confirm-dialog-confirm");
    expect(m.record).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Payment recorded.");
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(MESSAGE);
    expect(alerts()).toEqual([MESSAGE]);
    expect(m.sound).not.toHaveBeenCalled();
  });
});
