// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
const { complete, finishWaive, record, refresh, loadQuote, loadState } = vi.hoisted(() => ({ complete: vi.fn(), finishWaive: vi.fn(), record: vi.fn(), refresh: vi.fn(), loadQuote: vi.fn(), loadState: vi.fn() }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: loadQuote, getDashboardCheckoutStateAction: loadState }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: finishWaive, recordAppointmentSettlementAction: record }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: ({ appointmentId, open, initialMethod, initialFeeDraft }: { appointmentId: string; open: boolean; initialMethod?: string; initialFeeDraft?: unknown }) =>
    open ? createElement("div", { role: "dialog", "data-appointment": appointmentId, "data-method": initialMethod, "data-draft": JSON.stringify(initialFeeDraft) }, "Session checkout") : null,
}));
const appointmentId = "dashboard-appointment";
let host: HTMLDivElement;
let root: Root;
// Hints go away after some real seconds. The test may be over by then, and its window gone.
let timers: MockInstance<typeof window.setTimeout>;
const past = new Date(Date.now() - 60_000).toISOString();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  finishWaive.mockResolvedValue({ ok: true, message: "Visit completed and fee waived." });
  loadQuote.mockResolvedValue(null);
  loadState.mockResolvedValue(null);
  timers = vi.spyOn(window, "setTimeout");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  for (const { value } of timers.mock.results) window.clearTimeout(value);
  timers.mockRestore();
  host.remove();
});
async function render(
  status: string,
  startsAt?: string,
  paymentState: AppointmentPaymentState = "chargeable",
  dashboardCardOnFile?: CardOnFileStatus | null,
  dashboardChartOpenable?: boolean,
) {
  await act(async () => root.render(
    createElement(AppointmentCheckoutCell, { appointmentId, status, paymentState, dashboardStartsAt: startsAt, dashboardCardOnFile, dashboardChartOpenable }),
  ));
}
function button(label: string) {
  const match = [...host.querySelectorAll("button")].find(button => button.textContent === label);
  if (!match) throw new Error(`Missing ${label}`);
  return match;
}
const seeNewWords = () => vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(750) : new Promise(r => setTimeout(r, 750));
const click = async (label: string) => {
  if (button(label).getAttribute("aria-disabled") === "true") await act(async () => { await seeNewWords(); });
  await act(async () => { button(label).click(); });
};
const checkout = () => host.querySelector('[role="dialog"]');
describe("checkout for a confirmed dashboard visit", () => {
  it("offers one enabled way to finish the visit and review the saved-card charge", async () => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    complete.mockResolvedValue({ ok: true });
    await render("confirmed", past, "chargeable", "card_on_file");
    await click("Checkout");
    expect(button("Card").getAttribute("aria-pressed")).toBe("true");
    expect(button("Continue to card · $90.00 CAD").disabled).toBe(false);
    expect([...host.querySelectorAll("button")].some(b => b.textContent?.startsWith("Confirm payment"))).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    await click("Continue to card · $90.00 CAD");
    expect(complete).toHaveBeenCalledTimes(1);
    expect([...complete.mock.calls[0][0].entries()]).toEqual([["appointment_id", appointmentId]]);
    expect(checkout()?.getAttribute("data-method")).toBe("stripe");
    await render("completed", past);
    expect(checkout()?.getAttribute("data-appointment")).toBe(appointmentId);
  });
  it("opens the payment flow for this appointment only after explicit completion and keeps it open through refresh", async () => {
    complete.mockResolvedValue({ ok: true });
    await render("confirmed", past);
    await click("Checkout");
    for (const label of ["Card", "E-transfer", "Cash", "Other external", "Still owes", "Waive fee"]) {
      expect(button(label).disabled).toBe(false);
    }
    expect(document.activeElement).toBe(button("Card"));
    await click("E-transfer");
    expect(button("E-transfer").getAttribute("aria-pressed")).toBe("true");
    expect(complete).not.toHaveBeenCalled();
    expect(checkout()).toBeNull();
    await click("Complete appointment");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].get("appointment_id")).toBe(appointmentId);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(checkout()?.getAttribute("data-appointment")).toBe(appointmentId);
    expect(checkout()?.getAttribute("data-method")).toBe("paid_e_transfer");
    await render("completed", past);
    expect(checkout()?.getAttribute("data-appointment")).toBe(appointmentId);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });
  it("HON-206: the card-review label names the final fee as the owner edits it", async () => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    await render("confirmed", past, "chargeable", "card_on_file");
    await click("Checkout");
    expect(button("Continue to card · $90.00 CAD").disabled).toBe(false);
    const input = host.querySelector<HTMLInputElement>('[data-testid="checkout-final-fee"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "60.00");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Continue to card · $60.00 CAD")).toBeDefined();
  });
  it("completes the visit and records the edited fee and partial receipt in one action", async () => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    complete.mockResolvedValue({ ok: true });
    record.mockResolvedValue({ ok: true, code: "recorded", message: "ok", settlementId: "st" });
    await render("confirmed", past, "chargeable", "no_card");
    await click("Checkout");
    expect(button("Record $90.00 CAD").disabled).toBe(false);
    async function type(label: string, value: string) {
      const input = host.querySelector<HTMLInputElement>(`[data-testid="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await type("checkout-final-fee", "75.50");
    await type("checkout-fee-reason", "Agreed visit fee");
    await type("settlement-amount", "50.25");
    expect(host.textContent).toContain("$25.25 CAD");
    expect(complete).not.toHaveBeenCalled();
    await click("Record $50.25 CAD");
    expect([...complete.mock.calls[0][0].entries()]).toEqual([["appointment_id", appointmentId]]);
    expect(Object.fromEntries(record.mock.calls[0][0])).toEqual({
      appointment_id: appointmentId, amount_cents: "5025", reference_fee_cents: "9000", final_fee_cents: "7550",
      fee_adjustment_reason: "Agreed visit fee", method: "paid_e_transfer",
    });
    expect(checkout()).toBeNull();
  });
  it.each(["E-transfer", "Cash", "Still owes"])("with split payments on, %s completes the visit and opens the full checkout instead of recording", async label => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad", splitEnabled: true });
    complete.mockResolvedValue({ ok: true });
    await render("confirmed", past, "chargeable", "no_card");
    await click("Checkout");
    await click(label);
    expect([...host.querySelectorAll("button")].some(b => b.textContent?.startsWith("Record"))).toBe(false);
    await click("Complete appointment");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(checkout()).not.toBeNull();
  });
  it.each(["explicit waiver", "zero final fee"] as const)("finishes and waives in one action for %s", async outcome => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    await render("confirmed", past, "chargeable", "no_card");
    await click("Checkout");
    async function type(id: string, value: string) {
      const input = host.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    if (outcome === "explicit waiver") {
      await click("Waive fee");
      expect(host.textContent).toContain("Original fee");
      expect(host.textContent).toContain("Amount due$0.00 CAD");
      expect(host.querySelector('[data-testid="checkout-final-fee"]')).toBeNull();
    } else {
      await type("checkout-final-fee", "0.00");
    }
    expect(host.textContent).toContain("No payment will be taken.");
    expect(button("Confirm waiver").disabled).toBe(false);
    await click("Confirm waiver");
    expect(host.textContent).toContain("Enter a reason for the fee waiver.");
    expect(finishWaive).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    await type("checkout-fee-reason", "Courtesy");
    await click("Confirm waiver");
    expect(finishWaive).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(finishWaive.mock.calls[0][0])).toEqual({
      appointment_id: appointmentId, amount_cents: "9000", reference_fee_cents: "9000",
      final_fee_cents: "0", fee_adjustment_reason: "Courtesy",
    });
    expect(complete).not.toHaveBeenCalled();
    expect(checkout()).toBeNull();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not say waived when completion succeeds but settlement fails", async () => {
    loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    finishWaive.mockResolvedValue({ ok: false, completed: true, error: "Visit completed, but the fee waiver was not recorded." });
    await render("confirmed", past, "chargeable", "no_card");
    await click("Checkout");
    await click("Waive fee");
    const input = host.querySelector<HTMLInputElement>('[data-testid="checkout-fee-reason"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Courtesy");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Confirm waiver");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("fee waiver was not recorded");
    expect(checkout()).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("honours a fresh zero quote even if the cached roster showed a chargeable visit", async () => {
    loadQuote.mockResolvedValue({ referenceCents: 0, currency: "cad" });
    complete.mockResolvedValue({ ok: true });
    await render("confirmed", past, "no_session", "no_card");
    await click("Checkout");
    expect(host.textContent).toContain("No payment due");
    expect(host.querySelector("fieldset")).toBeNull();
    await click("Complete appointment");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(checkout()).toBeNull();
  });
  it("stays on the dashboard if cancelled or if completion fails", async () => {
    complete.mockResolvedValue({ ok: false, error: "Could not complete." });
    await render("confirmed", past);
    await click("Checkout");
    await click("Cash");
    await click("Cancel");
    expect(complete).not.toHaveBeenCalled();
    expect(checkout()).toBeNull();
    await click("Checkout");
    expect(button("Cash").getAttribute("aria-pressed")).toBe("false");
    await click("Still owes");
    await click("Complete appointment");
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("Could not complete.");
    expect(refresh).not.toHaveBeenCalled();
    expect(checkout()).toBeNull();
  });
  it("HON-11: the owner's own uncharted visit offers the saved card, preselected, with no chart requirement", async () => {
    await render("confirmed", past, "no_session", "card_on_file", true);
    await click("Checkout");
    expect(button("Card").disabled).toBe(false);
    expect(button("Card").getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain("treatment chart");
    expect(button("Continue to card").disabled).toBe(false);
  });
  it("HON-11: another practitioner's or an unassigned uncharted visit keeps today's rule: no card, chart wording, nothing completed", async () => {
    complete.mockResolvedValue({ ok: true });
    await render("confirmed", past, "no_session", "card_on_file", false);
    await click("Checkout");
    expect(button("Card").disabled).toBe(true);
    expect(host.textContent).toContain("A treatment chart is needed for card checkout.");
    expect(button("E-transfer").getAttribute("aria-pressed")).toBe("true");
    expect([...host.querySelectorAll("button")].some(b => b.textContent?.startsWith("Continue to card"))).toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });
  it("HON-11: the fresh read decides chart openability, so a visit reassigned away while the page was open loses the card", async () => {
    loadState.mockResolvedValue({ paymentState: "no_session", cardOnFile: "card_on_file", chartOpenable: false });
    await render("confirmed", past, "no_session", "card_on_file", true);
    await click("Checkout");
    expect(button("Card").disabled).toBe(true);
    expect(host.textContent).toContain("A treatment chart is needed for card checkout.");
  });
  it.each([
    ["chargeable", "no_card", "no saved card"],
    ["chargeable", "unavailable", "could not be verified"],
    ["no_session", "card_on_file", "treatment chart"],
  ] as const)("shows the eligible external methods for %s / %s", async (state, card, reason) => {
    await render("confirmed", past, state, card);
    await click("Checkout");
    expect(button("Card").disabled).toBe(true);
    expect(button("E-transfer").disabled).toBe(false);
    expect(document.activeElement).toBe(button("E-transfer"));
    expect(host.textContent).toContain(reason);
    expect(complete).not.toHaveBeenCalled();
  });
  it.each([
    ["chargeable", "no_card", "E-transfer"],
    ["no_session", "card_on_file", "E-transfer"],
    ["chargeable", "unavailable", null],
    ["chargeable", null, null],
  ] as const)("uses a local default for %s / %s and leaves the choice open in the next sheet", async (state, card, label) => {
    complete.mockResolvedValue({ok: true});
    await render("confirmed", past, state, card);
    await click("Checkout");
    expect(host.querySelector('[aria-pressed="true"]')?.textContent ?? null).toBe(label);
    expect(complete).not.toHaveBeenCalled();
    expect(checkout()).toBeNull();
    await click("Complete appointment");
    const completionBody: FormData = complete.mock.calls[0][0];
    expect([...completionBody.entries()]).toEqual([["appointment_id", appointmentId]]);
    expect(checkout()).not.toBeNull();
    expect(checkout()!.getAttribute("data-method")).toBeNull();
  });
  describe("fresh eligibility when the dialog opens", () => {
    it("enables and preselects Stripe when the visit was charted after the page loaded", async () => {
      loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "card_on_file" });
      complete.mockResolvedValue({ ok: true });
      await render("confirmed", past, "no_session", "card_on_file");
      await click("Checkout");
      expect(loadState).toHaveBeenCalledWith(appointmentId);
      expect(button("Card").disabled).toBe(false);
      expect(button("Card").getAttribute("aria-pressed")).toBe("true");
      expect(host.textContent).not.toContain("A treatment chart is needed for card checkout.");
      expect(button("Continue to card").disabled).toBe(false);
      await click("Continue to card");
      expect(checkout()?.getAttribute("data-method")).toBe("stripe");
    });
    it("enables Stripe when a card was added after the page loaded", async () => {
      loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "card_on_file" });
      await render("confirmed", past, "chargeable", "no_card");
      await click("Checkout");
      expect(button("Card").disabled).toBe(false);
      expect(button("Card").getAttribute("aria-pressed")).toBe("true");
    });
    it("keeps the chart requirement and its copy when the fresh read still has no chart", async () => {
      loadState.mockResolvedValue({ paymentState: "no_session", cardOnFile: "card_on_file" });
      await render("confirmed", past, "chargeable", "card_on_file");
      await click("Checkout");
      expect(button("Card").disabled).toBe(true);
      expect(host.textContent).toContain("A treatment chart is needed for card checkout.");
      expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
    });
    it("does not override a method the owner already chose, and falls back to the page values when the read fails", async () => {
      let resolve!: (v: unknown) => void;
      loadState.mockReturnValue(new Promise(r => { resolve = r; }));
      await render("confirmed", past, "no_session", "card_on_file");
      await click("Checkout");
      await click("Cash");
      await act(async () => resolve({ paymentState: "chargeable", cardOnFile: "card_on_file" }));
      expect(button("Cash").getAttribute("aria-pressed")).toBe("true");
      expect(button("Card").disabled).toBe(false);
      await click("Cancel");
      loadState.mockRejectedValue(new Error("offline"));
      await click("Checkout");
      expect(button("Card").disabled).toBe(true);
      expect(button("E-transfer").getAttribute("aria-pressed")).toBe("true");
    });
    it.each([
      ["no_session", "card_on_file", null, "A treatment chart is needed for card checkout."],
      ["chargeable", "no_card", null, "This client has no saved card."],
      ["chargeable", "unavailable", null, "Card status could not be verified."],
    ] as const)("drops a Stripe choice made from the page snapshot when the fresh read (%s / %s) makes Stripe unavailable", async (state, card, label, reason) => {
      let resolve!: (v: unknown) => void;
      loadState.mockReturnValue(new Promise(r => { resolve = r; }));
      await render("confirmed", past, "chargeable", "card_on_file");
      await click("Checkout");
      await click("Card");
      expect(button("Card").getAttribute("aria-pressed")).toBe("true");
      await act(async () => resolve({ paymentState: state, cardOnFile: card }));
      expect(button("Card").disabled).toBe(true);
      expect(button("Card").getAttribute("aria-pressed")).toBe("false");
      expect(host.querySelector('[aria-pressed="true"]')?.textContent ?? null).toBe(label);
      expect(host.textContent).toContain(reason);
    });
    it("ignores a read that answers after the dialog was closed and reopened", async () => {
      const pending: Array<(v: unknown) => void> = [];
      loadState.mockImplementation(() => new Promise(r => { pending.push(r); }));
      await render("confirmed", past, "no_session", "card_on_file");
      await click("Checkout");
      await click("Cancel");
      await click("Checkout");
      await act(async () => pending[1]({ paymentState: "no_session", cardOnFile: "card_on_file" }));
      await act(async () => pending[0]({ paymentState: "chargeable", cardOnFile: "card_on_file" }));
      expect(button("Card").disabled).toBe(true);
    });
  });
  describe("eligibility changes while the dialog stays open", () => {
    const uncharted = { paymentState: "no_session", cardOnFile: "card_on_file" };
    const charted = { paymentState: "chargeable", cardOnFile: "card_on_file" };
    afterEach(() => { vi.useRealTimers(); });
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    async function openUncharted() {
      vi.useFakeTimers();
      loadState.mockResolvedValue(uncharted);
      complete.mockResolvedValue({ ok: true });
      await render("confirmed", past, "no_session", "card_on_file");
      await click("Checkout");
      expect(button("Card").disabled).toBe(true);
    }
    it("re-reads on an interval and enables and preselects Stripe without reopening", async () => {
      await openUncharted();
      loadState.mockResolvedValue(charted);
      await tick(5000);
      expect(button("Card").disabled).toBe(false);
      expect(button("Card").getAttribute("aria-pressed")).toBe("true");
      expect(host.textContent).not.toContain("A treatment chart is needed for card checkout.");
      await click("Continue to card");
      expect(checkout()?.getAttribute("data-method")).toBe("stripe");
    });
    it("re-reads when the window regains focus", async () => {
      await openUncharted();
      const reads = loadState.mock.calls.length;
      loadState.mockResolvedValue(charted);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(loadState.mock.calls.length).toBe(reads + 1);
      expect(button("Card").disabled).toBe(false);
    });
    it("re-reads when the tab becomes visible", async () => {
      await openUncharted();
      const reads = loadState.mock.calls.length;
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(loadState.mock.calls.length).toBe(reads + 1);
    });
    it("stops re-reading once Stripe is eligible", async () => {
      await openUncharted();
      loadState.mockResolvedValue(charted);
      await tick(5000);
      const reads = loadState.mock.calls.length;
      await tick(30000);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(loadState.mock.calls.length).toBe(reads);
    });
    it("stops re-reading when the dialog is cancelled", async () => {
      await openUncharted();
      await click("Cancel");
      const reads = loadState.mock.calls.length;
      await tick(30000);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(loadState.mock.calls.length).toBe(reads);
    });
    it("keeps the current state when a re-read fails", async () => {
      await openUncharted();
      loadState.mockRejectedValue(new Error("offline"));
      await tick(5000);
      expect(button("Card").disabled).toBe(true);
      expect(host.textContent).toContain("A treatment chart is needed for card checkout.");
    });
    it("never overrides a method the owner chose, and passes that choice to the payment review", async () => {
      await openUncharted();
      await click("Cash");
      loadState.mockResolvedValue(charted);
      await tick(5000);
      expect(button("Card").disabled).toBe(false);
      expect(button("Cash").getAttribute("aria-pressed")).toBe("true");
    });
    it("announces, in a status region, that Stripe is now available when an unchosen default flips", async () => {
      await openUncharted();
      expect(host.textContent).not.toContain("Card is now available for this visit.");
      loadState.mockResolvedValue(charted);
      await tick(5000);
      const notice = [...host.querySelectorAll('[role="status"]')].find(n => n.textContent === "Card is now available for this visit.");
      expect(notice).toBeTruthy();
    });
    it("does not announce when the owner already chose a method", async () => {
      await openUncharted();
      await click("Cash");
      loadState.mockResolvedValue(charted);
      await tick(5000);
      expect(host.textContent).not.toContain("Card is now available for this visit.");
    });
    it("stops re-reading once the visit is completed elsewhere and the page refreshes", async () => {
      await openUncharted();
      const reads = loadState.mock.calls.length;
      await render("completed", past, "no_session", "card_on_file");
      await tick(30000);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(loadState.mock.calls.length).toBe(reads);
    });
    it("keeps at most one read in flight after a fast cancel and reopen with the old read still pending", async () => {
      vi.useFakeTimers();
      const pendingReads: Array<(v: unknown) => void> = [];
      loadState.mockImplementation(() => new Promise(r => { pendingReads.push(r); }));
      await render("confirmed", past, "no_session", "card_on_file");
      await click("Checkout");
      await click("Cancel");
      await click("Checkout");
      expect(pendingReads.length).toBe(2);
      await act(async () => pendingReads[0](uncharted));
      await tick(5000);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(pendingReads.length).toBe(2);
    });
    it("leaves the choice open when a Stripe choice becomes unavailable on a re-read", async () => {
      vi.useFakeTimers();
      loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "unavailable" });
      await render("confirmed", past, "chargeable", "card_on_file");
      await click("Checkout");
      await click("Card");
      loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "no_card" });
      await tick(5000);
      expect(button("Card").disabled).toBe(true);
      expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
    });
  });
  it.each(["paid", "processing", "free", "unavailable", "settled_waived"] as const)(
    "keeps completion accessible without new tenders for a %s visit", async state => {
      complete.mockResolvedValue({ok: true});
      await render("confirmed", past, state);
      await click("Mark completed");
      expect(host.querySelector("fieldset")).toBeNull();
      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!.click());
      expect(complete).toHaveBeenCalledTimes(1);
      expect(checkout()).toBeNull();
    },
  );
  it("keeps future appointments disabled and reserves this entry for the dashboard", async () => {
    await render("confirmed", new Date(Date.now() + 60_000).toISOString());
    expect(button("Checkout").disabled).toBe(true);
    await render("confirmed");
    expect(host.querySelector("button")).toBeNull();
    await render("cancelled", past);
    expect(host.querySelector("button")).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  });
});
