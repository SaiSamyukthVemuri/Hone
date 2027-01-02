// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CheckoutButton } from "@/components/checkout-button";

const { load, context, split } = vi.hoisted(() => ({
  load: vi.fn(), context: vi.fn(), split: vi.fn(),
}));
vi.mock("@/components/checkout-controls", () => {
  load();
  return { SessionPaymentPrepareCard: vi.fn(), AppointmentSettlementControls: vi.fn(), SplitVisitPayments: vi.fn() };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({}));
vi.mock("@/app/(app)/quick-checkout-actions", async () => ({ loadQuickCheckoutAction: (await import("./helpers/checkout-load")).checkoutLoad(context, split) }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({}));

it("warms payment controls without fetching a visit, then supports opening and closing checkout", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  context.mockResolvedValue({ ok: false, reason: "Test visit", settlement: null });
  split.mockResolvedValue({ enabled: false, state: null });
  await act(async () => root.render(createElement(CheckoutButton, { appointmentId: "appt", status: "completed" })));
  const button = host.querySelector("button")!;
  expect(load).not.toHaveBeenCalled();
  button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.dynamicImportSettled();
  expect(load).toHaveBeenCalledOnce();
  expect(context).not.toHaveBeenCalled();
  expect(split).not.toHaveBeenCalled();
  await act(async () => { button.focus(); button.click(); });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(context).toHaveBeenCalledWith("appt");
  expect(split).toHaveBeenCalledWith("appt");
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Test visit");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(button);
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
