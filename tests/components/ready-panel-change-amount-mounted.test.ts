// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-206 slice 1, mounted. An owner double-clicked Run charge and the second
// click landed on Confirm, charging the booked $90 instead of $60. These tests
// click the real controls and assert on the actions the card actually calls.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: async () => ({ ok: true }),
  waiveAppointmentFeeAction: async () => ({ ok: true }),
}));

const { SessionPaymentPrepareCard } = await import("@/components/session-payment-prepare-card");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOOKED = {
  kind: "resolved" as const,
  amountCents: 6_000,
  source: "service_price" as const,
  serviceName: "Electrolysis 15 min",
  durationMinutes: 15,
  customPricingNote: null,
};

const attempt = (over: Record<string, unknown> = {}) => ({
  id: "att-ready", status: "ready", amountCents: 9_000, currency: "cad", createdAt: "2026-12-07T00:00:00.000Z",
  stripePaymentIntentId: null, stripeChargeId: null, chargedAt: null, failedAt: null, failureCode: null, failureMessageSafe: null,
  receiptStatus: null, receiptSentAt: null, receiptEmailTo: null, receiptFailureCode: null, receiptFailureMessageSafe: null,
  refundStatus: null, stripeRefundStatus: null, refundAmountCents: null, refundedAt: null, stripeRefundId: null,
  cumulativeFullRefundVerified: false, refundFailureCode: null, refundFailureMessageSafe: null, ...over,
});

const eligibility = (attempts: unknown[], eligible: boolean) => eligible
  ? {
      eligible: true as const,
      session: { id: "sess-1", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null },
      appointment: { id: "appt-1", status: "completed", startsAt: null },
      client: { id: "client-1", name: "Test Client" },
      card: { id: "card-1", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
      cardAuthorization: { signatureId: "sig-1", templateVersion: 2, signedAt: "2026-01-01T00:00:00.000Z" },
      stripeAccountId: "acct_1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_1",
      existingAttempts: attempts,
      jurisdiction: { country: "CA" as const, currency: "cad" as const },
    }
  : {
      eligible: false as const,
      blockingReasons: ["A session payment attempt is already prepared for this session (status: ready). Cancel it before preparing another."],
      existingAttempts: attempts,
      jurisdiction: { country: "CA" as const, currency: "cad" as const },
    };

let host: HTMLDivElement;
let root: Root;
const executeAction = vi.fn();
const cancelReadyAction = vi.fn();
const prepareAction = vi.fn();
const noop = async () => ({ ok: false as const, error: "not called" });

function props(attempts: unknown[], eligible: boolean, extra: Record<string, unknown> = {}) {
  return {
    ...extra,
    sessionId: "sess-1",
    clientId: "client-1",
    eligibility: eligibility(attempts, eligible),
    amountResult: BOOKED,
    isOwner: true,
    prepareAction,
    executeAction,
    sendReceiptAction: noop,
    refundAction: noop,
    cancelReadyAction,
  } as never;
}

async function render(attempts: unknown[], eligible: boolean, extra: Record<string, unknown> = {}) {
  await act(async () => root.render(createElement(SessionPaymentPrepareCard, props(attempts, eligible, extra))));
}

const buttons = () => [...host.querySelectorAll("button")];
const ARMING_WAIT_MS = 650;
const waitForArming = () => act(async () => { await new Promise((r) => setTimeout(r, ARMING_WAIT_MS)); });
const byText = (re: RegExp) => buttons().find((b) => re.test(b.textContent ?? ""));

beforeEach(() => {
  vi.clearAllMocks();
  executeAction.mockResolvedValue({ ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" });
  cancelReadyAction.mockResolvedValue({ ok: true, previousAmountCents: 9_000 });
  prepareAction.mockResolvedValue({ ok: true, attemptId: "att-new" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the charge step cannot be confirmed by a double click", () => {
  it("shows the prepared tax even when the current rate and booked price differ", async () => {
    await render([attempt({ amountCents: 9040, taxCents: 1040 })], false, {
      saleTax: { kind: "taxed", label: "New rate", rateMilliPct: 5000 },
    });
    await act(async () => byText(/^Run charge$/)!.click());
    expect(host.textContent).toContain("Subtotal$80.00 CAD");
    expect(host.textContent).toContain("Tax$10.40 CAD");
    expect(byText(/^Confirm Stripe charge · \$90\.40 CAD$/)).toBeDefined();
    expect(executeAction).not.toHaveBeenCalled();
  });

  it("two clicks on Run charge arm the confirmation but never run the charge", async () => {
    await render([attempt()], false);
    const run = byText(/^Run charge$/);
    expect(run).toBeDefined();
    await act(async () => { run!.click(); });
    await act(async () => { run!.click(); });
    expect(executeAction).not.toHaveBeenCalled();
    const confirm = byText(/^Confirm Stripe charge · /);
    expect(confirm).toBeDefined();
    expect(confirm).not.toBe(run);
    expect(confirm!.parentElement).not.toBe(run!.parentElement);
    expect(run!.isConnected).toBe(true);
    expect(run!.disabled).toBe(true);
  });

  it("the separate Confirm control runs the charge once, with the amount on it", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    const confirm = byText(/^Confirm Stripe charge · \$90\.00 CAD$/);
    expect(confirm).toBeDefined();
    await waitForArming();
    await act(async () => { confirm!.click(); });
    expect(executeAction).toHaveBeenCalledTimes(1);
    const fd = executeAction.mock.calls[0][0] as FormData;
    expect(fd.get("attempt_id")).toBe("att-ready");
    expect(fd.get("confirm_charge")).toBe("true");
  });

  it("Confirm cannot be clicked until its arming delay has passed", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    const confirm = byText(/^Confirm Stripe charge · /)!;
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(confirm.disabled).toBe(false);
    await act(async () => { confirm.click(); });
    expect(executeAction).not.toHaveBeenCalled();
    await waitForArming();
    expect(byText(/^Confirm Stripe charge · /)!.getAttribute("aria-disabled")).toBe("false");
  });

  it("arming moves focus to Cancel inside a labelled confirmation group", async () => {
    await render([attempt()], false);
    const run = byText(/^Run charge$/)!;
    run.focus();
    await act(async () => { run.click(); });
    const box = host.querySelector('[data-testid="ready-confirm-step"]')!;
    expect(box.getAttribute("role")).toBe("group");
    const label = document.getElementById(box.getAttribute("aria-labelledby") ?? "");
    expect(label?.textContent).toContain("Charge $90.00 CAD");
    expect(document.activeElement).toBe(byText(/^Cancel$/));
  });

  it("arming keeps an earlier error and its blocking reasons in place, so Run charge does not move", async () => {
    executeAction.mockResolvedValueOnce({
      ok: false, outcome: "lineage_mismatch", error: "The charge could not be run.", blockingReasons: ["The studio's Stripe account is not ready to take charges."],
    });
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    await waitForArming();
    await act(async () => { byText(/^Confirm Stripe charge · /)!.click(); });
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("The charge could not be run.");
    expect(host.textContent).toContain("not ready to take charges");

    const run = byText(/^Run charge$/)!;
    const before = [...run.closest('[data-testid="ready-charge-section"]')!.children].indexOf(run.parentElement!);
    await act(async () => { run.click(); });
    await act(async () => { run.click(); });
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("The charge could not be run.");
    expect(host.textContent).toContain("not ready to take charges");
    const after = [...run.closest('[data-testid="ready-charge-section"]')!.children].indexOf(run.parentElement!);
    expect(after).toBe(before);
  });

  it("a confirmed charge that fails returns focus to Run charge", async () => {
    executeAction.mockResolvedValueOnce({ ok: false, outcome: "blocked", error: "The charge could not be run." });
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    await waitForArming();
    const confirm = byText(/^Confirm Stripe charge · /)!;
    confirm.focus();
    await act(async () => { confirm.click(); });
    expect(host.textContent).toContain("The charge could not be run.");
    expect(document.activeElement).toBe(byText(/^Run charge$/));
  });

  it("Cancel on the confirmation disarms it and Run charge is usable again", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    await act(async () => { byText(/^Cancel$/)!.click(); });
    expect(byText(/^Confirm Stripe charge/)).toBeUndefined();
    expect(byText(/^Run charge$/)!.disabled).toBe(false);
    expect(executeAction).not.toHaveBeenCalled();
  });
});

describe("Change amount on a prepared payment", () => {
  it("cancels the prepared attempt and reopens the prepare form with the old amount", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    expect(cancelReadyAction).toHaveBeenCalledTimes(1);
    const fd = cancelReadyAction.mock.calls[0][0] as FormData;
    expect(fd.get("attempt_id")).toBe("att-ready");
    expect(executeAction).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();

    // The refresh lands: the attempt is cancelled and the session is free again.
    await render([attempt({ status: "cancelled" })], true);
    const input = host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]');
    expect(input).not.toBeNull();
    expect(input!.value).toBe("90.00");
    // $90 differs from the booked $60, so the reason is required again, empty.
    const reason = host.querySelector<HTMLInputElement>('[data-testid="adjustment-reason-input"]');
    expect(reason).not.toBeNull();
    expect(reason!.value).toBe("");
    expect(reason!.required).toBe(true);
  });

  it("moves focus to the final-charge input when the reopened form first renders (HON-206 P3)", async () => {
    await render([attempt()], false);
    const change = host.querySelector<HTMLButtonElement>('[data-testid="ready-change-amount"]')!;
    change.focus();
    await act(async () => { change.click(); });
    await render([attempt({ status: "cancelled" })], true);
    const input = host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!;
    expect(document.activeElement).toBe(input);
  });

  it("does not take focus back from the reason field on a later render", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([attempt({ status: "cancelled" })], true);
    const reason = host.querySelector<HTMLInputElement>('[data-testid="adjustment-reason-input"]')!;
    reason.focus();
    await render([attempt({ status: "cancelled" })], true);
    expect(document.activeElement).toBe(reason);
  });

  it("an ordinary first prepare form does not move focus", async () => {
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    await render([], true);
    expect(host.querySelector('[data-testid="final-charge-input"]')).not.toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("between a successful Change amount and the refresh, the old panel accepts nothing", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    expect(cancelReadyAction).toHaveBeenCalledTimes(1);
    const change = host.querySelector<HTMLButtonElement>('[data-testid="ready-change-amount"]')!;
    expect(change.disabled).toBe(true);
    expect(byText(/^Run charge$/)!.disabled).toBe(true);
    await act(async () => { change.click(); });
    await act(async () => { byText(/^Run charge$/)!.click(); });
    expect(cancelReadyAction).toHaveBeenCalledTimes(1);
    expect(byText(/^Confirm Stripe charge/)).toBeUndefined();
  });

  it("never offers an abandoned amount again once a new attempt was prepared", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([attempt({ status: "cancelled" })], true);
    expect(host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!.value).toBe("90.00");
    const retried = attempt({ id: "att-new", amountCents: 7_500, createdAt: "2026-12-07T01:00:00.000Z" });
    await render([retried, attempt({ status: "cancelled" })], false);
    await render([{ ...retried, status: "failed", failedAt: "2026-12-07T01:05:00.000Z" }, attempt({ status: "cancelled" })], true);
    expect(host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!.value).toBe("60.00");
  });

  it("on the owner's settlement path too, a later failed attempt reopens at the booked default, not the abandoned amount", async () => {
    const owner = { appointmentId: "appt-1", canRecordSettlement: true, initialMethod: "stripe", settlementQuotedAmountCents: 6_000 };
    await render([attempt()], false, owner);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([attempt({ status: "cancelled" })], true, owner);
    expect(host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!.value).toBe("90.00");
    const otherTab = attempt({ id: "att-other", status: "failed", amountCents: 7_500, createdAt: "2026-12-07T01:00:00.000Z", failedAt: "2026-12-07T01:05:00.000Z" });
    await render([otherTab, attempt({ status: "cancelled" })], true, owner);
    expect(host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!.value).toBe("60.00");
  });

  async function typeInto(testId: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const OWNER = { appointmentId: "appt-1", canRecordSettlement: true, initialMethod: "stripe", settlementQuotedAmountCents: 6_000 };
  const finalCharge = () => host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')!.value;

  it("keeps the owner's new amount after Change amount, prepare and a declined charge", async () => {
    await render([attempt()], false, OWNER);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([attempt({ status: "cancelled" })], true, OWNER);
    await typeInto("final-charge-input", "75.00");
    await typeInto("adjustment-reason-input", "Shorter session");
    await act(async () => { byText(/^Checkout with Stripe$/)!.click(); });
    expect(prepareAction).toHaveBeenCalledTimes(1);
    const fresh = attempt({ id: "att-new", amountCents: 7_500, createdAt: "2026-12-07T01:00:00.000Z" });
    await render([fresh, attempt({ status: "cancelled" })], false, OWNER);
    await render([{ ...fresh, status: "failed", failedAt: "2026-12-07T01:05:00.000Z", failureCode: "card_declined" }, attempt({ status: "cancelled" })], true, OWNER);
    expect(finalCharge()).toBe("75.00");
  });

  it("keeps an unsubmitted edit when a newer attempt arrives from another tab", async () => {
    await render([attempt()], false, OWNER);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([attempt({ status: "cancelled" })], true, OWNER);
    await typeInto("final-charge-input", "75.00");
    const otherTab = attempt({ id: "att-other", status: "failed", amountCents: 8_000, createdAt: "2026-12-07T01:00:00.000Z", failedAt: "2026-12-07T01:05:00.000Z" });
    await render([otherTab, attempt({ status: "cancelled" })], true, OWNER);
    expect(finalCharge()).toBe("75.00");
  });

  it("after a declined charge, focus moves to the failure message that replaces the ready panel", async () => {
    executeAction.mockResolvedValueOnce({ ok: false, outcome: "failed", error: "Your card was declined.", failureCode: "card_declined" });
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    await waitForArming();
    const confirm = byText(/^Confirm Stripe charge · /)!;
    confirm.focus();
    await act(async () => { confirm.click(); });
    await render([attempt({ status: "failed", failedAt: "2026-12-07T00:10:00.000Z", failureCode: "card_declined" })], true);
    expect(byText(/^Run charge$/)).toBeUndefined();
    const target = host.querySelector<HTMLElement>('[data-testid="session-payment-failed"]');
    expect(target).not.toBeNull();
    expect(document.activeElement).toBe(target);
  });

  it("shows the refusal and keeps the prepared attempt when the server refuses", async () => {
    cancelReadyAction.mockResolvedValue({ ok: false, error: "This charge has already started, so its amount can no longer be changed." });
    await render([attempt()], false);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    expect(host.textContent).toContain("can no longer be changed");
    expect(byText(/^Run charge$/)).toBeDefined();
  });

  it("is not offered while the confirmation is armed", async () => {
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    const change = byText(/^Change amount$/);
    expect(change === undefined || change.disabled).toBe(true);
  });
});

describe("the prepare amount is derived from one rule, never written back into the draft", () => {
  const OWNER = { appointmentId: "appt-1", canRecordSettlement: true, initialMethod: "stripe", settlementQuotedAmountCents: 6_000 };
  const LOCAL = {};
  const finalCharge = () => host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')?.value;
  async function typeInto(testId: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const cancelled = attempt({ status: "cancelled" });
  const newer = (status: string) =>
    attempt({ id: "att-other", status, amountCents: 6_000, createdAt: "2026-12-07T01:00:00.000Z", ...(status === "failed" ? { failedAt: "2026-12-07T01:05:00.000Z", failureCode: "card_declined" } : {}) });
  async function changeAmount(extra: Record<string, unknown>) {
    await render([attempt()], false, extra);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([cancelled], true, extra);
  }

  for (const [path, extra] of [["fee draft", OWNER], ["local", LOCAL]] as const) {
    it(`${path} path: a newer attempt seen first as ready and then failed offers the booked amount, never the abandoned one`, async () => {
      await changeAmount(extra);
      expect(finalCharge()).toBe("90.00");
      await render([newer("ready"), cancelled], false, extra);
      await render([newer("failed"), cancelled], true, extra);
      expect(finalCharge()).toBe("60.00");
    });

    it(`${path} path: a newer attempt that arrives already failed offers the booked amount`, async () => {
      await changeAmount(extra);
      await render([newer("failed"), cancelled], true, extra);
      expect(finalCharge()).toBe("60.00");
    });

    it(`${path} path: an amount typed before another tab's attempt is kept through its ready and failed states`, async () => {
      await changeAmount(extra);
      await typeInto("final-charge-input", "75.00");
      await render([newer("ready"), cancelled], false, extra);
      await render([newer("failed"), cancelled], true, extra);
      expect(finalCharge()).toBe("75.00");
    });

    it(`${path} path: an owner edit is kept through prepare and a decline`, async () => {
      await changeAmount(extra);
      await typeInto("final-charge-input", "75.00");
      await typeInto("adjustment-reason-input", "Shorter session");
      await act(async () => { byText(/^Checkout with Stripe$/)!.click(); });
      expect(prepareAction).toHaveBeenCalledTimes(1);
      const fresh = attempt({ id: "att-new", amountCents: 7_500, createdAt: "2026-12-07T01:00:00.000Z" });
      await render([fresh, cancelled], false, extra);
      await render([{ ...fresh, status: "failed", failedAt: "2026-12-07T01:05:00.000Z", failureCode: "card_declined" }, cancelled], true, extra);
      expect(finalCharge()).toBe("75.00");
      expect(host.querySelector<HTMLInputElement>('[data-testid="adjustment-reason-input"]')?.value).toBe("Shorter session");
    });
  }

  it("an untouched reopened amount the owner prepares again is kept through a decline, as the owner chose it", async () => {
    await changeAmount(OWNER);
    await typeInto("adjustment-reason-input", "Package price");
    await act(async () => { byText(/^Checkout with Stripe$/)!.click(); });
    const fresh = attempt({ id: "att-new", amountCents: 9_000, createdAt: "2026-12-07T01:00:00.000Z" });
    await render([fresh, cancelled], false, OWNER);
    await render([{ ...fresh, status: "failed", failedAt: "2026-12-07T01:05:00.000Z", failureCode: "card_declined" }, cancelled], true, OWNER);
    expect(finalCharge()).toBe("90.00");
  });

  it("Change amount never writes the abandoned amount into the observed fee draft", async () => {
    const observed: Array<string | undefined> = [];
    const extra = { ...OWNER, onDraftObserved: (d: { finalFee: string } | undefined) => observed.push(d?.finalFee) };
    await changeAmount(extra);
    expect(finalCharge()).toBe("90.00");
    expect(observed).not.toContain("90.00");
  });

  it("with a still-owes settlement, Change amount reopens at the old amount, not the recorded balance", async () => {
    cancelReadyAction.mockResolvedValueOnce({ ok: true, previousAmountCents: 5_000 });
    const owes = { appointmentId: "appt-1", canRecordSettlement: true, settledMethod: "still_owes", settledId: "set-1", settledAmountCents: 9_000, settledQuotedCents: 6_000 };
    const prior = attempt({ amountCents: 5_000 });
    await render([prior], false, owes);
    await act(async () => { byText(/^Change amount$/)!.click(); });
    await render([{ ...prior, status: "cancelled" }], true, owes);
    expect(finalCharge()).toBe("50.00");
  });

  it("a confirmed charge that ends in manual review moves focus to the pending panel", async () => {
    executeAction.mockResolvedValueOnce({ ok: false, outcome: "needs_manual_review", error: "This payment needs manual review." });
    await render([attempt()], false);
    await act(async () => { byText(/^Run charge$/)!.click(); });
    await waitForArming();
    const confirm = byText(/^Confirm Stripe charge · /)!;
    confirm.focus();
    await act(async () => { confirm.click(); });
    await render([attempt({ status: "pending_stripe", stripePaymentIntentId: "pi_1" })], false);
    expect(byText(/^Run charge$/)).toBeUndefined();
    const target = host.querySelector<HTMLElement>('[data-testid="session-payment-pending"]');
    expect(target).not.toBeNull();
    expect(document.activeElement).toBe(target);
  });
});

describe("any owner edit of a reopened amount is the typed entry, whatever it equals", () => {
  const OWNER = { appointmentId: "appt-1", canRecordSettlement: true, initialMethod: "stripe", settlementQuotedAmountCents: 6_000 };
  const finalCharge = () => host.querySelector<HTMLInputElement>('[data-testid="final-charge-input"]')?.value;
  async function setField(testId: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const cancelled = attempt({ status: "cancelled" });
  async function submitPrepare() {
    await act(async () => { byText(/^Checkout with Stripe$/)!.click(); });
    expect(prepareAction).toHaveBeenCalledTimes(1);
    const fd = prepareAction.mock.calls[0][0] as FormData;
    return fd.get("final_amount_dollars");
  }

  for (const [path, extra] of [["fee draft", OWNER], ["local", {}]] as const) {
    it(`${path} path: setting a reopened $90 to exactly the booked 60.00 in one change keeps 60.00 and submits it`, async () => {
      await render([attempt()], false, extra);
      await act(async () => { byText(/^Change amount$/)!.click(); });
      await render([cancelled], true, extra);
      expect(finalCharge()).toBe("90.00");
      await setField("final-charge-input", "60.00");
      expect(finalCharge()).toBe("60.00");
      expect(await submitPrepare()).toBe("60.00");
    });

    it(`${path} path: after re-preparing the reopened amount and a decline, setting 60.00 in one change keeps it`, async () => {
      await render([attempt()], false, extra);
      await act(async () => { byText(/^Change amount$/)!.click(); });
      await render([cancelled], true, extra);
      await setField("adjustment-reason-input", "Package price");
      await act(async () => { byText(/^Checkout with Stripe$/)!.click(); });
      const fresh = attempt({ id: "att-new", amountCents: 9_000, createdAt: "2026-12-07T01:00:00.000Z" });
      await render([fresh, cancelled], false, extra);
      await render([{ ...fresh, status: "failed", failedAt: "2026-12-07T01:05:00.000Z", failureCode: "card_declined" }, cancelled], true, extra);
      expect(finalCharge()).toBe("90.00");
      prepareAction.mockClear();
      await setField("final-charge-input", "60.00");
      expect(finalCharge()).toBe("60.00");
      expect(await submitPrepare()).toBe("60.00");
    });
  }
});
