// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/components/completed-visit-checkout", async () => {
  const { createElement } = await import("react");
  return { CompletedVisitCheckout: () => createElement("div", { "data-testid": "open-panel" }) };
});
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { appointmentId: "a1", status: "completed", paymentState: "chargeable" as const, billed: true };
const part = { totalCents: 22500, paidCents: 5000, owedCents: 17500, waivedCents: 0, returnedCents: 0, unconfirmedCents: 0 };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const draw = (props: Record<string, unknown>) => act(async () => root.render(createElement(AppointmentCheckoutCell, { ...base, ...props } as never)));
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("the open checkout survives the row refreshing behind it", () => {
  it.each([
    ["a first part payment", {}, { partPaid: part }],
    ["the balance being cleared", { partPaid: part }, {}],
    ["a reviewed refund note", {}, { refundReviewedNote: "Refund reviewed" }],
  ])("%s keeps the panel open", async (_name, before, after) => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await draw(before);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="checkout-button"]')!.click());
    expect(host.querySelector('[data-testid="open-panel"]')).not.toBeNull();
    await draw(after);
    expect(host.querySelector('[data-testid="open-panel"]')).not.toBeNull();
  });
});
