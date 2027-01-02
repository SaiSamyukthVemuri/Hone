// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// What staff see when checkout opens: both reads answer, either one fails, or another visit is opened first.
const m = vi.hoisted(() => ({ context: vi.fn(), split: vi.fn(), requests: vi.fn(), pay: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: m.pay, executeSessionPaymentChargeAction: m.pay, sendPaymentChargeReceiptAction: m.pay,
  refundPaymentChargeAttemptAction: m.pay, cancelReadySessionPaymentAction: m.pay,
}));
vi.mock("@/app/(app)/quick-checkout-actions", async () => {
  const { checkoutLoad } = await import("./helpers/checkout-load");
  const load = checkoutLoad(m.context, m.split);
  return { loadQuickCheckoutAction: (id: string) => { m.requests(id); return load(id); }, openCheckoutChartAction: vi.fn() };
});
vi.mock("@/app/(app)/visit-payment-actions", () => ({ startSplitBillAction: vi.fn() }));
vi.mock("@/components/checkout-controls", () => ({
  SessionPaymentPrepareCard: (p: { appointmentId: string; settlementQuotedAmountCents: number } & Record<string, unknown>) => h("div", null,
    h("div", { "data-testid": "card" }, `${p.appointmentId} ${p.settlementQuotedAmountCents}`),
    ...PAYMENT_STEPS.map((step) => h("button", { key: step, onClick: () => void (p[step] as (fd: FormData) => Promise<unknown>)(new FormData()) }, step))),
  AppointmentSettlementControls: () => h("div", { "data-testid": "settle" }),
  SplitVisitPayments: (p: { appointmentId: string; state: { ledger: { bill: { totalCents: number } } } }) => h("div", { "data-testid": "split" }, `${p.appointmentId} ${p.state.ledger.bill.totalCents}`),
}));
const PAYMENT_STEPS = ["prepareAction", "executeAction", "sendReceiptAction", "refundAction", "cancelReadyAction"];
import { CompletedVisitCheckout } from "@/components/completed-visit-checkout";
import { loadCheckoutControls } from "@/components/load-checkout-controls";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const FAILED = "Could not load checkout.";
const visit = (id: string, cents: number) => ({
  ok: true, isOwner: true, sessionId: `s-${id}`, clientId: "c", clientName: `Client ${id}`,
  appointment: { id, status: "completed", startsAt: null, serviceName: null },
  eligibility: { eligible: true, blockingReasons: [], existingAttempts: [], card: { brand: "visa", last4: "4242" } }, amountResult: null,
  settlement: { appointmentId: id, canRecord: true, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, quotedAmountCents: cents, currency: "cad" },
});
const OFF = { enabled: false, state: null };
const billed = (cents: number) => ({ enabled: true, state: { ledger: { bill: { id: "b", totalCents: cents, currency: "cad" }, cards: [], externals: [], refunds: [] }, balance: null } });

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await loadCheckoutControls(); });
beforeEach(() => {
  vi.resetAllMocks();
  m.context.mockImplementation(async (id: string) => visit(id, 9000));
  m.split.mockResolvedValue(OFF);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const show = async (appointmentId: string, open = true) => {
  await act(async () => root.render(h(QuickCheckoutModal, { appointmentId, open, onClose: () => undefined })));
  await flush();
};
const at = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
function held<T>() {
  let done!: (v: T) => void;
  const promise = new Promise<T>((resolve) => { done = resolve; });
  return { promise, done };
}

describe("the checkout dialog", () => {
  it("sends one request each time it opens", async () => {
    await show("a");
    expect(m.requests.mock.calls).toEqual([["a"]]);
    await show("b");
    expect(m.requests.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("shows the split bill when both reads answer", async () => {
    m.split.mockResolvedValue(billed(4000));
    await show("a");
    expect(at("split")).toBe("a 4000");
    expect(at("card")).toBeNull();
  });

  it("offers a split when the studio has it on and the visit has no bill", async () => {
    m.split.mockResolvedValue({ enabled: true, state: null });
    await show("a");
    expect(at("card")).toBe("a 9000");
    expect(at("split-offer")).toContain("Split this payment");
  });

  it("still shows the ordinary checkout, with no error, when only the split read fails", async () => {
    m.split.mockRejectedValue(new Error("split"));
    await show("a");
    expect(at("card")).toBe("a 9000");
    expect(at("split")).toBeNull();
    expect(at("split-offer")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Retry checkout")).toBeUndefined();
  });

  it("says it could not load when the visit read fails, and Retry reads both again", async () => {
    m.context.mockRejectedValueOnce(new Error("visit"));
    m.split.mockResolvedValue(billed(4000));
    await show("a");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(FAILED);
    expect(at("split")).toBeNull();
    await act(async () => button("Retry checkout")!.click());
    await flush();
    expect(at("split")).toBe("a 4000");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(m.context).toHaveBeenCalledTimes(2);
    expect(m.split).toHaveBeenCalledTimes(2);
  });

  it("never shows the first visit's figures on the second when the first answers last", async () => {
    const slow = held<unknown>();
    m.context.mockImplementation((id: string) => (id === "a" ? slow.promise : Promise.resolve(visit(id, 5000))));
    m.split.mockImplementation(async (id: string) => (id === "a" ? billed(4000) : OFF));
    await show("a");
    await show("b");
    expect(at("card")).toBe("b 5000");
    await act(async () => slow.done(visit("a", 9000)));
    await flush();
    expect(at("card")).toBe("b 5000");
    expect(at("split")).toBeNull();
  });

  it("drops the first visit's split bill when that part answers last", async () => {
    const slow = held<unknown>();
    m.split.mockImplementation((id: string) => (id === "a" ? slow.promise : Promise.resolve(OFF)));
    await show("a");
    await show("b");
    await act(async () => slow.done(billed(4000)));
    await flush();
    expect(at("card")).toBe("b 9000");
    expect(at("split")).toBeNull();
  });

  describe.each(PAYMENT_STEPS)("after %s", (step) => {
    const press = async (ok: boolean) => {
      m.pay.mockResolvedValue({ ok });
      await act(async () => button(step)!.click());
      await flush();
    };

    it("shows the new figures and the new split bill, with one more request", async () => {
      await show("a");
      m.context.mockImplementation(async (id: string) => visit(id, 2500));
      await press(true);
      expect(at("card")).toBe("a 2500");
      m.split.mockResolvedValue(billed(4000));
      await press(true);
      expect(at("split")).toBe("a 4000");
      expect(m.requests).toHaveBeenCalledTimes(3);
    });

    it("keeps what was shown when that refresh fails, and reads nothing again after a refusal", async () => {
      await show("a");
      m.context.mockRejectedValueOnce(new Error("visit"));
      await press(true);
      expect(at("card")).toBe("a 9000");
      expect(host.querySelector('[role="alert"]')).toBeNull();
      await press(false);
      expect(m.requests).toHaveBeenCalledTimes(2);
    });
  });

  it("ignores an answer that comes after the dialog closed", async () => {
    const slow = held<unknown>();
    m.context.mockReturnValueOnce(slow.promise);
    await show("a");
    await show("a", false);
    await act(async () => slow.done(visit("a", 1234)));
    await flush();
    expect(host.textContent).toBe("");
    await show("a");
    expect(at("card")).toBe("a 9000");
  });
});

describe("checkout on a completed visit", () => {
  const open = async (appointmentId: string) => {
    await act(async () => root.render(h(CompletedVisitCheckout, { appointmentId, onClose: () => undefined })));
    await flush();
  };
  const dialog = () => host.querySelector('[role="alertdialog"]');

  it("opens the one dialog when the split read fails", async () => {
    m.split.mockRejectedValue(new Error("split"));
    await open("a");
    expect(dialog()?.textContent).toContain("Continue to card · $90.00 CAD");
    expect(at("quick-checkout-modal")).toBeNull();
  });

  it("hands a billed visit to the full checkout", async () => {
    m.split.mockResolvedValue(billed(4000));
    await open("a");
    expect(dialog()).toBeNull();
    expect(at("split")).toBe("a 4000");
  });

  it("falls back to the full checkout, which reads again, when the visit read fails", async () => {
    m.context.mockRejectedValueOnce(new Error("visit"));
    await open("a");
    expect(dialog()).toBeNull();
    expect(at("card")).toBe("a 9000");
  });

  it("keeps the second visit's fee when the first answers last", async () => {
    const slow = held<unknown>();
    m.context.mockImplementation((id: string) => (id === "a" ? slow.promise : Promise.resolve(visit(id, 5000))));
    await open("a");
    await open("b");
    await act(async () => slow.done(visit("a", 9000)));
    await flush();
    expect(dialog()?.textContent).toContain("Continue to card · $50.00 CAD");
  });
});
