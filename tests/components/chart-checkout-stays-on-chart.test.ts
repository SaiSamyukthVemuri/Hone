// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCheckoutControls } from "@/components/load-checkout-controls";
const { getContext } = vi.hoisted(() => ({ getContext: vi.fn() }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getQuickCheckoutContextAction: getContext, openCheckoutChartAction: vi.fn(),
  getDashboardCheckoutQuoteAction: vi.fn(), getDashboardCheckoutStateAction: vi.fn(),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }), startSplitBillAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: vi.fn(),
  sendPaymentChargeReceiptAction: vi.fn(), refundPaymentChargeAttemptAction: vi.fn(), cancelReadySessionPaymentAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions", () => ({ linkChartToVisitAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn() }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(),
}));
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartActionBar, ChartUnlinkedCheckout } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { visitStates } from "@/app/(app)/clients/[id]/sessions/[sessionId]/visit-states";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await loadCheckoutControls(); });
beforeEach(() => {
  vi.clearAllMocks();
  getContext.mockResolvedValue({ ok: false, isOwner: true, clientId: "client", reason: "Card payment is not available.", settlement: null });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("checkout opened from the chart", () => {
  it("offers no link that navigates away from the chart, while other entry points keep theirs", async () => {
    await act(async () => root.render(h(QuickCheckoutModal, { appointmentId: "appt", open: true, stayOnPage: true, onClose: vi.fn() })));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain("Card payment is not available.");
    expect(host.querySelector("a")).toBeNull();
    await act(async () => root.render(h(QuickCheckoutModal, { appointmentId: "appt2", open: true, onClose: vi.fn() })));
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector("a")?.textContent).toBe("Open the client’s sessions");
  });
});

const inNewView = (child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } }, child);

describe("chart bottom bar and standalone charts", () => {
  it("does not call an empty chart complete when checkout finished the visit", () => {
    const el = document.createElement("div");
    const finish = { sessionId: "s", doneHref: "/x", aftercareExplained: true };
    const states = (blocks: number) => visitStates({ appointmentStatus: "completed", chartedCount: blocks, chartUnit: "block", paymentBadge: "Paid", amountDue: null });
    el.innerHTML = renderToStaticMarkup(inNewView(h(ChartActionBar, { states: states(0), finish })));
    expect(el.textContent).not.toContain("Chart complete");
    expect(el.textContent).toContain("Not charted yet");
    el.innerHTML = renderToStaticMarkup(inNewView(h(ChartActionBar, { states: states(2), finish })));
    expect(el.textContent).toContain("Charted · 2 blocks");
  });

  it("tells the owner of a standalone chart where to check out, in plain words", () => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(inNewView(h(ChartUnlinkedCheckout, { sessionId: "s", clientId: "client", visits: [] })));
    expect(el.querySelector("h2")?.textContent).toBe("Not linked to a visit");
    expect(el.querySelector("a")?.getAttribute("href")).toBe("/clients/client?book=1");
    expect(el.textContent).not.toMatch(/—|_/);
  });
});
