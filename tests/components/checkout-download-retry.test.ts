// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";

const context = vi.hoisted(() => vi.fn(async () => ({ ok: false, reason: "Test visit", settlement: null })));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getQuickCheckoutContextAction: context }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({}));

it("reports a failed cold download and retries from the open dialog", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.doMock("@/components/checkout-controls", () => { throw new Error("offline"); });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(createElement(QuickCheckoutModal, {
    appointmentId: "appt", open: true, onClose: vi.fn(),
  })));
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load checkout");
  expect(host.querySelector('[aria-label="Close checkout"]')).not.toBeNull();
  const retry = [...host.querySelectorAll("button")].find(b => b.textContent === "Retry checkout")!;
  vi.doMock("@/components/checkout-controls", () => ({
    SessionPaymentPrepareCard: vi.fn(), AppointmentSettlementControls: vi.fn(), SplitVisitPayments: vi.fn(),
  }));
  await act(async () => { retry.click(); await vi.dynamicImportSettled(); });
  expect(host.textContent).toContain("Test visit");
  expect(context).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  vi.doUnmock("@/components/checkout-controls");
  vi.unstubAllGlobals();
});
