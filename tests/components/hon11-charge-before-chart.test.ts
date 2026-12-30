// @vitest-environment jsdom
import { act, createElement } from "react";
import { accessibleName } from "@/tests/helpers/accessible-name";
import { createRoot, type Root } from "react-dom/client";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCheckoutControls } from "@/components/load-checkout-controls";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
const { getContext, openChart, loadQuote, loadState, complete, refresh } = vi.hoisted(() => ({
  getContext: vi.fn(), openChart: vi.fn(), loadQuote: vi.fn(), loadState: vi.fn(), complete: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getQuickCheckoutContextAction: getContext, openCheckoutChartAction: openChart,
  getDashboardCheckoutQuoteAction: loadQuote, getDashboardCheckoutStateAction: loadState,
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }), startSplitBillAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: vi.fn(),
  sendPaymentChargeReceiptAction: vi.fn(), refundPaymentChargeAttemptAction: vi.fn(), cancelReadySessionPaymentAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(),
}));

const settlement = { appointmentId: "appointment", canRecord: true, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: 9000, currency: "cad" };
const noChart = { ok: false, isOwner: true, clientId: "client", noChart: true, reason: "No treatment session for this appointment yet, so a card charge is not available.", settlement };

let host: HTMLDivElement;
let root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => { await loadCheckoutControls(); });
beforeEach(() => {
  vi.clearAllMocks();
  loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
  loadState.mockResolvedValue(null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const modal = (initialMethod?: "stripe" | "paid_cash") =>
  act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: true, initialMethod, onClose: vi.fn() })));
const flush = () => act(async () => { await Promise.resolve(); });

describe("HON-11: Dashboard checkout charges a saved card before the visit is charted", () => {
  it("Dashboard: an uncharted visit with a saved card keeps Stripe selectable and preselected, and finishing hands the card review on", async () => {
    complete.mockResolvedValue({ ok: true });
    await act(async () => root.render(createElement(AppointmentCheckoutCell, {
      appointmentId: "appointment", status: "confirmed", paymentState: "no_session",
      dashboardStartsAt: new Date(Date.now() - 60_000).toISOString(), dashboardCardOnFile: "card_on_file", dashboardChartOpenable: true,
    })));
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Checkout")!.click());
    const stripe = [...host.querySelectorAll("button")].find(b => accessibleName(b) === "Card")!;
    expect(stripe.disabled).toBe(false);
    expect(stripe.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain("A treatment chart is needed for card checkout.");
    expect(openChart).not.toHaveBeenCalled();
    getContext.mockResolvedValue(noChart);
    openChart.mockResolvedValue({ ok: false, reason: "stop" });
    await act(async () => { await new Promise(r => setTimeout(r, 750)); });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent?.startsWith("Continue to card"))!.click());
    expect(complete).toHaveBeenCalledTimes(1);
    await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
  });

  it("after the owner chose the card, the review opens the visit's chart once and then shows the card charge", async () => {
    getContext.mockResolvedValueOnce(noChart);
    getContext.mockResolvedValue({ ...noChart, reason: "still loading" });
    openChart.mockResolvedValue({ ok: true, sessionId: "chart", created: true });
    await modal("stripe");
    await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
    expect(openChart).toHaveBeenCalledWith("appointment");
    expect(getContext).toHaveBeenCalledTimes(2);
    await flush();
    await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
  });

  it("asks the server for the chart once per open, even when the re-read still shows no chart", async () => {
    let reread!: (v: unknown) => void;
    getContext.mockResolvedValueOnce(noChart);
    getContext.mockImplementationOnce(() => new Promise(r => { reread = r; }));
    getContext.mockResolvedValue(noChart);
    openChart.mockResolvedValue({ ok: true, sessionId: "chart", created: true });
    await modal("stripe");
    for (let i = 0; i < 4; i += 1) await flush();
    expect(getContext).toHaveBeenCalledTimes(2);
    await act(async () => reread(noChart));
    for (let i = 0; i < 4; i += 1) await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
    await act(async () => root.render(createElement(QuickCheckoutModal, { appointmentId: "appointment", open: false, initialMethod: "stripe", onClose: vi.fn() })));
    await modal("stripe");
    for (let i = 0; i < 4; i += 1) await flush();
    expect(openChart).toHaveBeenCalledTimes(2);
  });

  it("never opens a chart on its own when the owner did not choose the card", async () => {
    getContext.mockResolvedValue(noChart);
    await modal();
    await modal("paid_cash");
    await flush();
    expect(openChart).not.toHaveBeenCalled();
  });

  it.each([
    ["a staff member", { isOwner: false }],
    ["a free visit", { settlement: { ...settlement, quotedAmountCents: 0 } }],
    ["a visit not yet finished", { settlement: { ...settlement, canRecord: false } }],
    ["a visit already paid another way", { settlement: { ...settlement, settledMethod: "paid_cash" } }],
    ["any other refusal", { noChart: undefined }],
  ])("opens no chart for %s", async (_label, patch) => {
    getContext.mockResolvedValue({ ...noChart, ...patch });
    await modal("stripe");
    await flush();
    expect(openChart).not.toHaveBeenCalled();
  });

  it("shows why and keeps the existing choices when the chart cannot be opened, without retrying by itself", async () => {
    getContext.mockResolvedValue(noChart);
    openChart.mockResolvedValue({ ok: false, reason: "This client has no saved card." });
    await modal("stripe");
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This client has no saved card.");
    expect(host.querySelector('[data-testid="appointment-settlement-controls"]')).not.toBeNull();
    await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
  });
});

describe("HON-11: reopening checkout on a completed visit with no chart can still take the saved card", () => {
  const chip = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Charge the saved card");
  it("shows an explicit card button that opens the chart once and re-reads the charge", async () => {
    getContext.mockResolvedValueOnce({ ...noChart, cardChartOpenable: true });
    getContext.mockResolvedValue({ ...noChart, reason: "still loading" });
    openChart.mockResolvedValue({ ok: true, sessionId: "chart", created: true });
    await modal();
    await flush();
    expect(openChart).not.toHaveBeenCalled();
    expect(chip()).toBeDefined();
    await act(async () => chip()!.click());
    await flush();
    expect(openChart).toHaveBeenCalledTimes(1);
    expect(getContext).toHaveBeenCalledTimes(2);
  });
  it("after a failed attempt the owner can try again", async () => {
    getContext.mockResolvedValue({ ...noChart, cardChartOpenable: true });
    openChart.mockResolvedValueOnce({ ok: false, reason: "The card charge could not be opened. Refresh and try again." });
    await modal();
    await flush();
    await act(async () => chip()!.click());
    await flush();
    expect(host.textContent).toContain("The card charge could not be opened.");
    openChart.mockResolvedValueOnce({ ok: true, sessionId: "chart", created: true });
    await act(async () => chip()!.click());
    await flush();
    expect(openChart).toHaveBeenCalledTimes(2);
  });
  it("offers no card button when the server says this visit's chart cannot be opened from checkout", async () => {
    getContext.mockResolvedValue({ ...noChart, cardChartOpenable: false });
    await modal();
    await flush();
    expect(chip()).toBeUndefined();
    expect(openChart).not.toHaveBeenCalled();
  });
});
