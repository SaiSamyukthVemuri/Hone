// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: vi.fn(), getDashboardCheckoutStateAction: vi.fn() }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: vi.fn(), recordAppointmentSettlementAction: vi.fn() }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn() }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartActionBar, VisitStateStrip } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { paymentDueSummary, visitStates } from "@/app/(app)/clients/[id]/sessions/[sessionId]/visit-states";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
const HST = { kind: "taxed", label: "hst", rateMilliPct: 13000 } as const;
const due = paymentDueSummary({ subtotalCents: 4000, saleTax: HST, currency: "cad" });
const BEFORE_CHECKOUT = visitStates({ appointmentStatus: "confirmed", chartedCount: 0, chartUnit: "block", paymentBadge: "Payment due", amountDue: due?.total ?? null });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const texts = (prefix: string) => ["appointment", "chart", "payment"].map(k => host.querySelector(`[data-testid="${prefix}-${k}"]`)?.textContent ?? null);

describe("the header and the action bar show one set of visit states", () => {
  it("the header reads its states from visitStates, not its own charting and payment labels", () => {
    const status = PAGE.slice(PAGE.indexOf("styles.status"), PAGE.indexOf("styles.started"));
    expect(status).toContain('<VisitStateStrip states={states} placement="header" />');
    expect(status).not.toContain("chartingLabel(");
    expect(status).not.toContain("{paymentBadge}");
  });

  it("renders the same names and labels, including the tax-inclusive amount due, at the top and the bottom", async () => {
    await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
      h("div", null,
        h(VisitStateStrip, { states: BEFORE_CHECKOUT, placement: "header" }),
        h(ChartActionBar, { states: BEFORE_CHECKOUT, finish: { sessionId: "s", doneHref: "/clients/c?tab=sessions", aftercareExplained: true } }),
      ),
    )));
    expect(texts("header-state")).toEqual(texts("visit-state"));
    expect(texts("header-state")).toEqual(["AppointmentNot completed", "ChartNot charted yet", "PaymentDue · $45.20 CAD"]);
    expect(host.textContent).not.toContain("No treatment charted yet");
  });
});

it("keeps a paid completed appointment independent of the tracked chart and its saved blocks", () => {
  const visit = { appointmentStatus: "completed", chartedCount: 1, paymentBadge: "Paid", amountDue: null };
  const open = visitStates({ ...visit, chartUnit: "block", chartComplete: false });
  expect(open.chart).toEqual({ done: false, label: "Chart open · 1 block" });
  expect(open.payment?.done).toBe(true);
  expect(open.appointment?.done).toBe(true);
  const completed = visitStates({ ...visit, chartUnit: "block", chartComplete: true });
  expect(completed.chart).toEqual({ done: true, label: "Chart complete · 1 block" });
  expect(completed.appointment).toEqual(open.appointment);
  expect(completed.payment).toEqual(open.payment);
  expect(visitStates({ ...visit, chartUnit: "block" }).chart.label).toBe("Charted · 1 block");
});

it("sizes only this chart from the toolbar border box without forcing a second layout", async () => {
  let resize!: (entries: Partial<ResizeObserverEntry>[]) => void;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(read: typeof resize) { resize = read; }
    observe() {}
    disconnect = disconnect;
  });
  try {
    host.setAttribute("data-charting-view", "new");
    const finish = { sessionId: "s", doneHref: "/clients/c?tab=sessions", aftercareExplained: true };
    const draw = (view: "new" | "current") => act(async () => root.render(
      h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
        h(ChartActionBar, { states: BEFORE_CHECKOUT, finish })),
    ));
    await draw("new");
    const bar = host.querySelector<HTMLElement>('[data-testid="chart-action-bar"]')!;
    const layout = vi.spyOn(bar, "offsetHeight", "get").mockReturnValue(80);
    const write = vi.spyOn(host.style, "setProperty");
    const size = { target: bar, borderBoxSize: [{ blockSize: 64.2, inlineSize: 390 }] };
    resize([size]);
    resize([size]);
    expect(layout).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    expect(host.style.getPropertyValue("--chart-bar")).toBe("64px");
    expect(document.documentElement.style.getPropertyValue("--chart-bar")).toBe("");
    resize([{ target: bar }]);
    expect(host.style.getPropertyValue("--chart-bar")).toBe("80px");
    await draw("current");
    expect(disconnect).toHaveBeenCalled();
    resize([size]);
    expect(host.style.getPropertyValue("--chart-bar")).toBe("");
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
