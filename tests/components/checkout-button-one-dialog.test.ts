// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ ctx: vi.fn(), record: vi.fn(), supersede: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getQuickCheckoutContextAction: m.ctx }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: m.record, supersedeAppointmentSettlementAction: m.supersede, waiveAppointmentFeeAction: vi.fn(),
}));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: ({ open }: { open: boolean }) => (open ? h("div", { "data-testid": "quick-checkout-modal" }) : null),
}));

import { pressGuardRest } from "./helpers/press-guard";
import { CheckoutButton } from "@/components/checkout-button";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx = (settledMethod: string | null) => ({
  ok: true, isOwner: true, sessionId: "s", clientId: "c", clientName: "Synthetic client",
  appointment: { id: "appt", status: "completed", startsAt: null, serviceName: null },
  eligibility: { eligible: true, existingAttempts: [], card: { brand: "visa", last4: "4242" } },
  amountResult: null,
  settlement: {
    appointmentId: "appt", canRecord: true, quotedAmountCents: 4000, currency: "cad", saleTax: { kind: "taxed", label: "hst", rateMilliPct: 13000 },
    settledMethod, settledId: settledMethod ? "st-1" : null, settledAmountCents: settledMethod ? 4520 : null,
    settledQuotedCents: settledMethod ? 4000 : null, settledSubtotalCents: settledMethod ? 4000 : null,
  },
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  m.record.mockResolvedValue({ ok: true, code: "recorded", message: "ok" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === label);
const click = (el: HTMLElement | undefined) => act(async () => { el!.click(); });
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

async function open(settled: string | null) {
  m.ctx.mockResolvedValue(ctx(settled));
  await act(async () => root.render(h(CheckoutButton, { appointmentId: "appt", status: "completed" })));
  await click(host.querySelector<HTMLButtonElement>('[data-testid="checkout-button"]')!);
  await settle();
}

describe("Dashboard and Calendar Checkout on a completed visit uses the one Checkout dialog", () => {
  it("opens the dialog, not the session payment panel, for an unpaid completed visit", async () => {
    await open(null);
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
    await pressGuardRest();
    await click(button("Cash"));
    await click(button("Record $45.20 CAD"));
    await settle();
    expect(m.record).toHaveBeenCalledTimes(1);
  });

  it("opens the dialog for a Still owes balance with the amount owed", async () => {
    await open("still_owes");
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("$45.20 CAD");
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
  });

  it("opens nothing until clicked", async () => {
    m.ctx.mockResolvedValue(ctx(null));
    await act(async () => root.render(h(CheckoutButton, { appointmentId: "appt", status: "completed" })));
    expect(m.ctx).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
