// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  ctx: vi.fn(), split: vi.fn(), record: vi.fn(), waive: vi.fn(), supersede: vi.fn(), finishWaive: vi.fn(), complete: vi.fn(),
  modal: vi.fn(), refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getQuickCheckoutContextAction: m.ctx, getDashboardCheckoutQuoteAction: vi.fn(), getDashboardCheckoutStateAction: vi.fn(), openCheckoutChartAction: vi.fn(),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: m.split, startSplitBillAction: vi.fn() }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: m.record, waiveAppointmentFeeAction: m.waive, supersedeAppointmentSettlementAction: m.supersede,
  finishVisitAndWaiveFeeAction: m.finishWaive,
}));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: m.complete }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: (props: { open: boolean }) => { m.modal(props); return props.open ? h("div", { "data-testid": "quick-checkout-modal" }) : null; },
}));
vi.mock("next/dynamic", async () => {
  const mod = await import("@/components/quick-checkout-modal");
  return { default: () => mod.QuickCheckoutModal };
});

import { pressGuardRest } from "./helpers/press-guard";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartCheckout, ChartCheckoutButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HST = { kind: "taxed", label: "hst", rateMilliPct: 13000 } as const;
type Settled = { settledMethod: string | null; settledId: string | null; settledAmountCents: number | null; settledSubtotalCents: number | null; settledFeeTax?: unknown };
const UNSETTLED: Settled = { settledMethod: null, settledId: null, settledAmountCents: null, settledSubtotalCents: null };
const OWES: Settled = { settledMethod: "still_owes", settledId: "st-1", settledAmountCents: 5650, settledSubtotalCents: 5000 };

function context(quoted: number, settled: Settled, attempts: unknown[] = []) {
  return {
    ok: true, isOwner: true, sessionId: "s", clientId: "c", clientName: "Synthetic client",
    appointment: { id: "appt", status: "completed", startsAt: "2026-12-16T15:00:00.000Z", serviceName: "Electrolysis" },
    eligibility: { eligible: true, existingAttempts: attempts, card: { brand: "visa", last4: "4242" } },
    amountResult: null,
    settlement: {
      appointmentId: "appt", canRecord: true, quotedAmountCents: quoted, currency: "cad", saleTax: HST,
      settledQuotedCents: settled.settledMethod ? quoted : null, ...settled,
    },
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  m.split.mockResolvedValue({ enabled: false, state: null });
  m.record.mockResolvedValue({ ok: true, code: "recorded", message: "ok" });
  m.waive.mockResolvedValue({ ok: true, code: "recorded", message: "ok" });
  m.supersede.mockResolvedValue({ ok: true, code: "recorded", message: "ok" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const button = (label: string) => buttons().find(b => b.textContent === label);
const click = (el: HTMLElement | undefined) => act(async () => { el!.click(); });
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const dialog = () => host.querySelector('[role="alertdialog"]');

async function openFromChart(ctx: unknown) {
  m.ctx.mockResolvedValue(ctx);
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
    h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: h(ChartCheckoutButton) }))));
  await click(button("Checkout"));
  await settle();
  await pressGuardRest();
}

describe("Checkout from the chart on a completed visit opens the one Checkout dialog", () => {
  it("records a tax-inclusive cash payment once, without completing the visit again or showing the old session payment panel", async () => {
    await openFromChart(context(4000, UNSETTLED));
    expect(dialog()).not.toBeNull();
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
    expect(buttons().map(b => b.textContent)).toEqual(expect.arrayContaining(["Card", "E-transfer", "Cash", "Other external", "Still owes", "Waive fee"]));
    for (const gone of ["Session payment", "SESSION PAYMENT", "Card total", "Record payment received"]) expect(host.textContent).not.toContain(gone);
    await click(button("Cash"));
    const primary = button("Record $45.20 CAD")!;
    await click(primary);
    await click(primary);
    await settle();
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.record).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries((m.record.mock.calls[0][0] as FormData).entries())).toMatchObject({ appointment_id: "appt", amount_cents: "4520", method: "paid_cash" });
    expect(dialog()).toBeNull();
  });

  it("collects a recorded Still owes balance as the taxed amount owed, keeping the original record", async () => {
    await openFromChart(context(5000, { ...OWES, settledFeeTax: { subtotalCents: 5000, taxCents: 650, lines: [{ label: "HST", taxCents: 650 }] } }));
    expect(dialog()?.textContent).toContain("$56.50 CAD");
    expect(dialog()?.querySelector('[data-testid="checkout-owed-tax"]')?.textContent).toBe("Service $50.00 + HST $6.50");
    expect(button("Still owes")).toBeUndefined();
    expect(button("Waive fee")).toBeUndefined();
    for (const gone of ["Card total", "Record payment received"]) expect(host.textContent).not.toContain(gone);
    await click(button("E-transfer"));
    await click(button("Record $56.50 CAD"));
    await settle();
    expect(m.record).not.toHaveBeenCalled();
    expect(m.supersede).toHaveBeenCalledTimes(1);
    const fd = Object.fromEntries((m.supersede.mock.calls[0][0] as FormData).entries());
    expect(fd).toMatchObject({ settlement_id: "st-1", appointment_id: "appt", amount_cents: "5650", method: "paid_e_transfer" });
    expect(String(fd.reason).trim()).not.toBe("");
  });

  it("waives the fee of a completed visit with Record waiver, never finishing the visit", async () => {
    await openFromChart(context(4000, UNSETTLED));
    await click(button("Waive fee"));
    const reason = host.querySelector<HTMLInputElement>('[data-testid="checkout-fee-reason"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reason, "Synthetic goodwill");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Record waiver"));
    await settle();
    expect(m.finishWaive).not.toHaveBeenCalled();
    expect(m.waive).toHaveBeenCalledTimes(1);
  });

  it("hands Card to the card checkout with the card preselected", async () => {
    await openFromChart(context(4000, UNSETTLED));
    await click(button("Card"));
    await click(button("Continue to card · $45.20 CAD"));
    await settle();
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).not.toBeNull();
    expect(m.modal).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, initialMethod: "stripe", appointmentId: "appt" }));
    expect(m.record).not.toHaveBeenCalled();
  });

  it("keeps the full checkout, with its split payment, when the studio has split payments on", async () => {
    m.split.mockResolvedValue({ enabled: true, state: null });
    await openFromChart(context(4000, UNSETTLED));
    expect(dialog()).toBeNull();
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).not.toBeNull();
  });

  it("keeps the full card checkout when a card charge already exists for the visit", async () => {
    await openFromChart(context(4000, UNSETTLED, [{ id: "att", status: "failed" }]));
    expect(dialog()).toBeNull();
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).not.toBeNull();
  });
});
