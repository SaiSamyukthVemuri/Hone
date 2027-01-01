// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { refresh, push } = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push, replace: push }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: vi.fn(), getDashboardCheckoutStateAction: vi.fn() }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: vi.fn(), recordAppointmentSettlementAction: vi.fn() }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn() }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("@/components/quick-checkout-modal", () => ({ QuickCheckoutModal: () => null }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartActionBar, ChartCheckout, ChartPaymentDue } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { paymentDueSummary, visitStates } from "@/app/(app)/clients/[id]/sessions/[sessionId]/visit-states";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";
import { saleTaxBreakdown } from "@/lib/billing/tax/sale-tax-rate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HST = { kind: "taxed", label: "hst", rateMilliPct: 13000 } as const;

// The Kappa visit Sam saw on 16 Dec: appointment completed through the chart, the
// session a normal draft with one block, no bill and no payment.
const CHLOE = visitStates({ appointmentStatus: "completed", chartedCount: 1, chartUnit: "block", paymentBadge: "Payment due", amountDue: "$45.20" });

describe("three independent visit states", () => {
  it("reproduces the Chloe state as completed appointment, charted draft and payment still due", () => {
    expect(CHLOE.appointment).toEqual({ done: true, label: "Completed" });
    expect(CHLOE.chart).toEqual({ done: true, label: "Charted · 1 block" });
    expect(CHLOE.payment).toEqual({ done: false, label: "Due · $45.20" });
  });

  it("derives each state only from its own source", () => {
    const charted = visitStates({ appointmentStatus: "confirmed", chartedCount: 2, chartUnit: "block", paymentBadge: "Paid", amountDue: null });
    expect(charted.appointment).toEqual({ done: false, label: "Not completed" });
    expect(charted.chart.label).toBe("Charted · 2 blocks");
    expect(charted.payment).toEqual({ done: true, label: "Paid" });
    const empty = visitStates({ appointmentStatus: "completed", chartedCount: 0, chartUnit: "entry", paymentBadge: null, amountDue: null });
    expect(empty.chart).toEqual({ done: false, label: "Not charted yet" });
    expect(empty.payment).toBeNull();
    expect(visitStates({ appointmentStatus: null, chartedCount: 1, chartUnit: "entry", paymentBadge: null, amountDue: null }).appointment).toBeNull();
  });
});

describe("amount due includes tax", () => {
  it("matches checkout: $40 + 13% HST = $45.20 and $50 + 13% HST = $56.50", () => {
    expect(paymentDueSummary({ subtotalCents: 4000, saleTax: HST, currency: "cad" })).toEqual({
      total: "$45.20 CAD", subtotal: "$40.00 CAD", tax: { label: "HST", amount: "$5.20 CAD" },
    });
    expect(paymentDueSummary({ subtotalCents: 5000, saleTax: HST, currency: "cad" })?.total).toBe("$56.50 CAD");
  });

  it("shows no tax line for an exempt or untaxed visit and no amount when tax cannot be confirmed", () => {
    expect(paymentDueSummary({ subtotalCents: 4000, saleTax: { kind: "off" }, currency: "cad" })).toEqual({ total: "$40.00 CAD", subtotal: null, tax: null });
    expect(paymentDueSummary({ subtotalCents: 4000, saleTax: { kind: "taxed", label: null, rateMilliPct: null }, currency: "cad" })?.tax).toBeNull();
    expect(paymentDueSummary({ subtotalCents: 4000, saleTax: { kind: "refused", message: "x" }, currency: "cad" })).toBeNull();
    expect(paymentDueSummary({ subtotalCents: 0, saleTax: HST, currency: "cad" })).toBeNull();
    expect(paymentDueSummary({ billedOwedCents: 4520, currency: "cad" })).toEqual({ total: "$45.20 CAD", subtotal: null, tax: null });
  });

  it("writes HST, GST and PST in capitals through one helper", () => {
    expect(displayTaxLabel("hst")).toBe("HST");
    expect(displayTaxLabel("gst + pst")).toBe("GST + PST");
    expect(displayTaxLabel("Qst")).toBe("QST");
    expect(displayTaxLabel("City levy")).toBe("City levy");
    expect(saleTaxBreakdown(4000, HST).label).toBe("HST");
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("chart action bar for the Chloe visit", () => {
  it("never says the chart is complete because the appointment is, and shows three separate states", async () => {
    await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
      h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: h("div", null,
        h(ChartPaymentDue, { due: paymentDueSummary({ subtotalCents: 4000, saleTax: HST, currency: "cad" }) }),
        h(ChartActionBar, { states: CHLOE, finish: { sessionId: "s", doneHref: "/clients/c?tab=sessions", aftercareExplained: true } }),
      ) }),
    )));
    const text = host.textContent ?? "";
    expect(text).not.toContain("Chart complete");
    expect(host.querySelector('[data-testid="visit-state-appointment"]')?.textContent).toContain("Completed");
    expect(host.querySelector('[data-testid="visit-state-chart"]')?.textContent).toContain("Charted · 1 block");
    expect(host.querySelector('[data-testid="visit-state-payment"]')?.textContent).toContain("Due · $45.20");
    expect(host.querySelector('[data-testid="chart-payment-due"]')?.textContent).toContain("Payment due · $45.20 CAD");
    expect(host.querySelector('[data-testid="chart-payment-breakdown"]')?.textContent).toMatch(/Subtotal\s*\$40\.00 CAD.*HST\s*\$5\.20 CAD.*Total\s*\$45\.20 CAD/);
    const labels = [...host.querySelectorAll("button, a")].map(b => b.textContent?.trim());
    for (const gone of ["Complete chart", "Back to Sessions", "Done, back to client", "Save visit", "Review & finish ↓"]) expect(labels).not.toContain(gone);
    expect(labels.filter(l => l === "Finish chart")).toHaveLength(1);
  });
});
