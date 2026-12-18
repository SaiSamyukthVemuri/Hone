// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskCheckout } from "@/app/(desk)/desk/DeskCheckout";
const api = vi.hoisted(() => ({ getDeskCheckoutAction: vi.fn(), recordDeskPaymentAction: vi.fn() }));
vi.mock("@/app/(desk)/desk/checkout-actions", () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The desk shows the visit's real settlement: a visit the owner recorded as still owing or waived is never shown as Paid, and the desk
// offers no payment form for it (recording one would be refused; the owner handles it).
const base = { appointmentStatus: "completed", amountCents: 22500, currency: "cad", methods: ["paid_cash", "paid_e_transfer", "paid_other_external"], settledMethod: null };
let el: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
});
async function render(checkout: Record<string, unknown>) {
  api.getDeskCheckoutAction.mockResolvedValue({ ok: true, checkout: { ...base, ...checkout } });
  await act(async () => root.render(createElement(DeskCheckout, { studioId: "studio", appointmentId: "appt" })));
}

describe("desk checkout shows the visit's real payment state", () => {
  it("a part-paid visit shows what is still owed, never Paid, and offers no payment form", async () => {
    await render({ payment: "partial", settledMethod: "paid_cash", remainingCents: 5000 });
    expect(el.querySelector('[data-testid="desk-checkout-partial"]')?.textContent).toMatch(/^Part paid: .*50\.00 still owed\. Ask the studio owner before taking the rest\.$/);
    expect(el.querySelector('[data-testid="desk-checkout-paid"]')).toBeNull();
    expect(el.textContent).not.toMatch(/Record payment/);
  });
  it("a genuinely paid visit shows Paid with its method and no payment form", async () => {
    await render({ payment: "paid", settledMethod: "paid_cash" });
    expect(el.querySelector('[data-testid="desk-checkout-paid"]')?.textContent).toBe("Paid · Cash");
    expect(el.textContent).not.toMatch(/Record payment/);
  });
  it.each([
    ["still_owes", /The studio owner recorded that the client still owes for this visit\. Ask the studio owner before taking a payment\./],
    ["waived", /The studio owner waived the fee for this visit\. Ask the studio owner before taking a payment\./],
  ])("an owner-recorded %s visit is not shown as Paid and offers no payment form", async (payment, text) => {
    await render({ payment, settledMethod: payment });
    expect(el.textContent).toMatch(text);
    expect(el.textContent).not.toMatch(/Paid/);
    expect(el.querySelector('[data-testid="desk-checkout-paid"]')).toBeNull();
    expect(el.querySelector('[data-testid="desk-checkout-owner-settled"]')).not.toBeNull();
    expect(el.textContent).not.toMatch(/Record payment|Amount due/);
    expect(api.recordDeskPaymentAction).not.toHaveBeenCalled();
  });
});
