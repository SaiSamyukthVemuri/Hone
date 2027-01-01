// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { accessibleName } from "@/tests/helpers/accessible-name";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { complete, record, finishWaive, refresh, loadQuote, loadState } = vi.hoisted(() => ({
  complete: vi.fn(), record: vi.fn(), finishWaive: vi.fn(), refresh: vi.fn(), loadQuote: vi.fn(), loadState: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: loadQuote, getDashboardCheckoutStateAction: loadState }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: finishWaive, recordAppointmentSettlementAction: record }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: ({ open }: { open: boolean }) => (open ? h("div", { "data-testid": "quick-checkout-modal" }) : null),
}));

import { pressGuardRest } from "./helpers/press-guard";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const past = new Date(Date.now() - 60_000).toISOString();
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  loadQuote.mockResolvedValue({ referenceCents: 4000, currency: "cad", saleTax: { kind: "taxed", label: "hst", rateMilliPct: 13000 } });
  loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "card_on_file", chartOpenable: true, savedCard: "Visa ending in 4242" });
  complete.mockResolvedValue({ ok: true });
  record.mockResolvedValue({ ok: true, code: "recorded", message: "ok", settlementId: "st" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const button = (label: string) => buttons().find(b => accessibleName(b) === label);
const click = (el: HTMLElement | undefined) => act(async () => { el!.click(); });

async function openCheckout(cardOnFile: "card_on_file" | "no_card" = "card_on_file") {
  await act(async () => root.render(h(DashboardCheckoutEntry, {
    appointmentId: "appt", startsAt: past, status: "confirmed", paymentState: "chargeable", cardOnFile, chartOpenable: true, children: null,
  })));
  await click(button("Checkout"));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await pressGuardRest();
}

describe("one checkout with one next action", () => {
  it("names the card method Card and shows the saved card", async () => {
    await openCheckout();
    expect(button("Stripe")).toBeUndefined();
    expect(button("Card")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[data-testid="checkout-saved-card"]')?.textContent).toBe("Saved card: Visa ending in 4242");
    expect(button("Continue to card · $45.20 CAD")).toBeDefined();
  });

  it("offers a single primary action, never a competing Confirm payment beside Finish visit", async () => {
    await openCheckout();
    await click(button("Cash"));
    const labels = buttons().map(b => b.textContent);
    expect(labels.filter(l => /^(Confirm payment|Finish visit)/.test(l ?? ""))).toEqual([]);
    expect(labels).toContain("Record $45.20 CAD");
    const cancel = button("Cancel")!;
    expect(cancel.className).toContain("whitespace-nowrap");
  });

  it("completes the visit and records the tax-inclusive cash payment once, even on a double click", async () => {
    await openCheckout();
    await click(button("Cash"));
    const primary = button("Record $45.20 CAD")!;
    await click(primary);
    await click(primary);
    await act(async () => { await Promise.resolve(); });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    const fd = record.mock.calls[0][0] as FormData;
    expect(Object.fromEntries(fd.entries())).toMatchObject({ appointment_id: "appt", amount_cents: "4520", method: "paid_cash", reference_fee_cents: "4000", final_fee_cents: "4000" });
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
  });

  it("never records a payment when the visit could not be completed, and opens checkout when recording fails after completion", async () => {
    complete.mockResolvedValueOnce({ ok: false, error: "Not yet started." });
    await openCheckout();
    await click(button("E-transfer"));
    await click(button("Record $45.20 CAD"));
    expect(record).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Not yet started.");

    record.mockResolvedValueOnce({ ok: false, code: "error", message: "Could not record. Try again." });
    await pressGuardRest();
    await click(button("Record $45.20 CAD"));
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).not.toBeNull();
    expect(host.textContent).toContain("Could not record. Try again.");
  });
});
