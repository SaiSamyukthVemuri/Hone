// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompletedVisitCheckout } from "@/components/completed-visit-checkout";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { ManualFeeChargeCard } from "@/app/(app)/calendar/[id]/ManualFeeChargeCard";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import { NO_CARD_ON_FILE_REASON } from "@/lib/billing/session-payment-types";

// Every button that records, charges or refunds and can appear or change under a finger. A press may only run words that were there, at rest, before it began.
const api = vi.hoisted(() => ({
  complete: vi.fn(), record: vi.fn(), supersede: vi.fn(), waive: vi.fn(), finishWaive: vi.fn(), quote: vi.fn(), state: vi.fn(), context: vi.fn(), split: vi.fn(),
  prepareSplit: vi.fn(), runSplit: vi.fn(), external: vi.fn(), confirmTransfer: vi.fn(), review: vi.fn(),
  execute: vi.fn(), refund: vi.fn(), feePrepare: vi.fn(), feeCharge: vi.fn(), feeRefund: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: api.complete }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getDashboardCheckoutQuoteAction: api.quote, getDashboardCheckoutStateAction: api.state, getQuickCheckoutContextAction: api.context, openCheckoutChartAction: vi.fn(),
}));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: api.record, supersedeAppointmentSettlementAction: api.supersede,
  waiveAppointmentFeeAction: api.waive, finishVisitAndWaiveFeeAction: api.finishWaive,
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  getSplitStateAction: api.split, startSplitBillAction: vi.fn(), prepareSplitCardPaymentAction: api.prepareSplit, runSplitCardPaymentAction: api.runSplit,
  recordExternalPaymentAction: api.external, confirmTransferAction: api.confirmTransfer, resolveRefundReviewAction: api.review, refundCardPaymentAction: vi.fn(),
  refundExternalPaymentAction: vi.fn(), voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(),
  markRefundReviewedAction: vi.fn(), sendSplitCardReceiptAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: vi.fn(), executeSessionPaymentChargeAction: api.execute, sendPaymentChargeReceiptAction: vi.fn(),
  refundPaymentChargeAttemptAction: api.refund, cancelReadySessionPaymentAction: vi.fn(),
}));
vi.mock("@/app/(app)/calendar/[id]/manual-fee-actions", () => ({
  prepareManualFeeChargeAction: api.feePrepare, chargeManualFeeAttemptAction: api.feeCharge, cancelManualFeeChargeAttemptAction: vi.fn(),
  sendFeeReceiptAction: vi.fn(), refundFeeAttemptAction: api.feeRefund, closeDeclinedFeeAttemptAction: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  api.complete.mockResolvedValue({ ok: true });
  for (const saved of [api.record, api.supersede, api.waive]) saved.mockResolvedValue({ ok: true, code: "recorded", message: "ok", settlementId: "s" });
  api.split.mockResolvedValue({ enabled: false, state: null });
  api.prepareSplit.mockResolvedValue({ ok: true, attemptId: "card-1", currency: "cad", amountCents: 5000 });
  for (const answered of [api.confirmTransfer, api.review]) answered.mockResolvedValue({ ok: true, code: "ok", note: { tone: "ok", message: "ok" }, state: null });
  api.runSplit.mockReturnValue(new Promise(() => {}));
  api.execute.mockResolvedValue({ ok: false, outcome: "blocked", error: "stopped here" });
  api.refund.mockResolvedValue({ ok: false, outcome: "blocked", error: "stopped here" });
  api.feeCharge.mockResolvedValue({ ok: true });
  api.feeRefund.mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = (element: Parameters<Root["render"]>[0]) => act(async () => { root.render(element); });
const find = (words: RegExp) => [...host.querySelectorAll("button")].find(b => words.test(b.textContent ?? ""));
const byId = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`) ?? undefined;
const said = () => [...host.querySelectorAll('[role="status"]')].map(n => n.textContent).join(" | ");
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
function held() {
  let answer!: (value: unknown) => Promise<void>;
  const reply = new Promise(resolve => { answer = value => act(async () => { resolve(value); }); });
  return { reply, answer };
}

const pointer = (pointerType: string) => (b: HTMLButtonElement) => act(async () => {
  const down = new MouseEvent("pointerdown", { bubbles: true });
  Object.defineProperty(down, "pointerType", { value: pointerType });
  b.dispatchEvent(down);
  b.click();
});
const key = (name: string) => (b: HTMLButtonElement) => act(async () => {
  if (b.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))) b.click();
});
const PRESSES = {
  mouse: pointer("mouse"), finger: pointer("touch"), pen: pointer("pen"), Enter: key("Enter"), Space: key(" "),
  "screen reader, a click with no pointer": (b: HTMLButtonElement) => act(async () => { b.click(); }),
};

const SETTLEMENT = { appointmentId: "visit", canRecord: true, quotedAmountCents: 9000, settledMethod: null, settledId: null, settledAmountCents: null, settledQuotedCents: null, currency: "cad", saleTax: null };
const NO_CHART = { ok: false, reason: "No chart yet.", clientId: "client", noChart: true, retryable: false, isOwner: true, cardChartOpenable: false, settlement: SETTLEMENT };
const common = {
  session: { id: "chart", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null },
  appointment: { id: "visit", startsAt: null, status: "completed", serviceName: "Treatment" }, client: { id: "client", name: "Test Client" },
  jurisdiction: { country: "CA", currency: "cad" },
};
const NO_CARD = { ...common, eligible: false, blockingReasons: [NO_CARD_ON_FILE_REASON], card: null, cardAuthorization: null, existingAttempts: [] };
const WITH_CARD = {
  ...common, eligible: true, card: { id: "card", brand: "Visa", last4: "4242", expMonth: 6, expYear: 2030 }, existingAttempts: [] as unknown[],
  cardAuthorization: { signedAt: "2026-01-01T10:00:00Z", signatureId: "sig", templateVersion: 1 }, stripeAccountId: "a", stripeCustomerId: "c", stripePaymentMethodId: "m",
};
const PRICE = { kind: "resolved", amountCents: 9000, source: "service_price", serviceName: "Treatment", durationMinutes: 30, customPricingNote: null };
const attempt = (status: string) => ({
  id: "attempt", status, amountCents: 9000, currency: "cad", createdAt: "2026-12-01T10:00:00Z", stripePaymentIntentId: status === "ready" ? null : "pi",
  stripeChargeId: status === "ready" ? null : "ch", chargedAt: status === "ready" ? null : "2026-12-01T10:01:00Z", failedAt: null, failureCode: null, failureMessageSafe: null,
  receiptStatus: "sent", receiptSentAt: null, receiptEmailTo: null, receiptFailureCode: null, receiptFailureMessageSafe: null, refundStatus: null, stripeRefundStatus: null,
  refundAmountCents: null, refundedAt: null, stripeRefundId: null, cumulativeFullRefundVerified: false, refundFailureCode: null, refundFailureMessageSafe: null,
});
const chartCard = (eligibility: unknown, extra: object = {}) => createElement(SessionPaymentPrepareCard, {
  sessionId: "chart", clientId: "client", appointmentId: "visit", isOwner: true, eligibility, amountResult: PRICE, settlementQuotedAmountCents: 9000,
  canRecordSettlement: true, prepareAction: vi.fn(), executeAction: api.execute, sendReceiptAction: vi.fn(), refundAction: api.refund, ...extra,
} as never);

const ledger = (over: Partial<VisitLedger> = {}): VisitLedger => ({
  bill: { id: "bill", totalCents: 9000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-01T00:00:00Z" },
  cards: [], externals: [], refunds: [], ...over,
});
const splitState = (over?: Partial<VisitLedger>) => ({ ledger: ledger(over), balance: visitBalance(ledger(over)) });
const splitPanel = (over?: Partial<VisitLedger>) => {
  const onChanged = (next: unknown) => { if (next) root.render(createElement(SplitVisitPayments, { appointmentId: "visit", currency: "cad", state: next as never, onChanged })); };
  return createElement(SplitVisitPayments, { appointmentId: "visit", currency: "cad", state: splitState(over), onChanged });
};
const PAID_FIFTY = { cards: [{ kind: "card" as const, id: "card-1", amountCents: 5000, status: "succeeded", at: "2026-12-01T00:00:00Z", platformFeeCents: null }] };
const TRANSFER = { externals: [{ kind: "external" as const, id: "t", method: "paid_e_transfer" as const, amountCents: 9000, state: "pending_confirmation" as const, at: "2026-12-01T00:00:00Z", note: null }] };

const feeState = (kind: string) => ({ kind, label: kind, blocksNewCharge: true, mayRefreshCharge: false, mayCloseDeclined: false });
const fee = (kind: string) => ({
  id: "fee", charge_type: "late_cancel", amount_cents: 5000, currency: "cad", calc: null, created_at: "2026-12-01T10:00:00Z", state: feeState(kind),
  refund: { kind: "not_refunded", line: null, mayStartRefund: kind === "succeeded" }, charged_at: null, failed_at: null, failure_code: null, failure_message: null,
  cancelled_at: null, cancelled_reason: null, refunded_at: null, receipt_sent: false,
});
const feeCard = (attempts: unknown[]) => {
  const side = {
    eligible: true, blockingReasons: [], amountCents: 5000, feeBasis: null, currency: "cad", clientName: "Test Client", serviceName: "Treatment", startsAt: null,
    card: { brand: "visa", last4: "4242" }, cardAuthorizationSignedAt: null, policyAcknowledgedAt: null, attempts,
  };
  return createElement(ManualFeeChargeCard, { appointmentId: "visit", lateCancel: side, noShow: { ...side, attempts: [] } } as never);
};

type Surface = { name: string; words: string; before: () => Promise<unknown>; change: () => Promise<unknown>; button: () => HTMLButtonElement | undefined; ran: () => number };
const reads = { context: held() };
const checkoutReads = (element: Parameters<Root["render"]>[0]) => async () => {
  reads.context = held();
  api.context.mockReturnValue(reads.context.reply);
  await show(element);
};
const WITH_CHART_NO_CARD = { ok: true, isOwner: true, sessionId: "chart", clientId: "client", clientName: "Test Client", appointment: common.appointment, settlement: SETTLEMENT, eligibility: NO_CARD, amountResult: PRICE };
const STILL_OWES = { ...NO_CHART, settlement: { ...SETTLEMENT, settledMethod: "still_owes", settledId: "old", settledAmountCents: 4000 } };
const loaded = (element: Parameters<Root["render"]>[0], context: unknown) => async () => {
  await checkoutReads(element)();
  await reads.context.answer(context);
  await pass(1000);
};
const choose = (method: string) => act(async () => { byId(`settlement-open-${method}`)!.click(); });
const chosen = () => [...host.querySelectorAll('fieldset button[aria-pressed="true"]')].map(b => b.textContent);
const sheet = createElement(QuickCheckoutModal, { appointmentId: "visit", open: true, onClose: vi.fn() });
const completed = createElement(CompletedVisitCheckout, { appointmentId: "visit", onClose: vi.fn() });
const eTransfer = () => byId("settlement-confirm-paid_e_transfer");
const main = () => byId("confirm-dialog-confirm");
const SURFACES: Surface[] = [
  { name: "second Checkout sheet, a method just chosen", words: "Confirm payment · $90.00 CAD",
    before: loaded(sheet, NO_CHART), change: () => choose("paid_e_transfer"), button: eTransfer, ran: () => api.record.mock.calls.length },
  { name: "second Checkout sheet with a chart and no saved card", words: "Confirm payment · $90.00 CAD",
    before: loaded(sheet, WITH_CHART_NO_CARD), change: () => choose("paid_e_transfer"),
    button: eTransfer, ran: () => api.record.mock.calls.length },
  { name: "Checkout on a completed visit", words: "Record $90.00 CAD",
    before: loaded(completed, NO_CHART), change: () => choose("paid_e_transfer"), button: main, ran: () => api.record.mock.calls.length },
  { name: "Checkout on a completed visit that still owes", words: "Record $40.00 CAD",
    before: loaded(completed, STILL_OWES), change: () => choose("paid_e_transfer"),
    button: main, ran: () => api.supersede.mock.calls.length },
  { name: "waiver carried into the card form", words: "Record waiver",
    before: () => show(null), change: () => show(chartCard(WITH_CARD, { initialMethod: "stripe", initialFeeDraft: { referenceCents: 9000, finalFee: "0", received: null, reason: "Courtesy" } })),
    button: () => find(/^Record waiver$/), ran: () => api.waive.mock.calls.length },
  { name: "Confirm card charge after Run charge", words: "Confirm card charge · $90.00 CAD",
    before: () => show(chartCard({ ...WITH_CARD, eligible: false, blockingReasons: ["prepared"], existingAttempts: [attempt("ready")] })),
    change: () => act(async () => { find(/^Run charge$/)!.click(); }), button: () => find(/^Confirm card charge/), ran: () => api.execute.mock.calls.length },
  { name: "Confirm refund after Refund charge", words: "Confirm: refund charge ($90.00 CAD)",
    before: () => show(chartCard({ ...WITH_CARD, eligible: false, blockingReasons: ["paid"], existingAttempts: [attempt("succeeded")] })),
    change: () => act(async () => { find(/^Refund charge$/)!.click(); }), button: () => find(/^Confirm: refund charge/), ran: () => api.refund.mock.calls.length },
  { name: "split payments, card and full amount filled in", words: "Charge card $90.00 CAD",
    before: () => show(null), change: () => show(splitPanel()), button: () => find(/^Charge card/), ran: () => api.prepareSplit.mock.calls.length },
  { name: "split payments, the rest filled in after a part was charged", words: "Charge card $40.00 CAD",
    before: async () => {
      reads.context = held();
      api.runSplit.mockReturnValue(reads.context.reply);
      await show(splitPanel());
      await pass(1000);
      await type(host.querySelector('input[inputmode="decimal"]')!, "50.00");
      await PRESSES.mouse(find(/^Charge card/)!);
      expect(api.prepareSplit).toHaveBeenCalledTimes(1);
      api.prepareSplit.mockClear();
    },
    change: () => reads.context.answer({ outcome: "succeeded", state: splitState(PAID_FIFTY) }), button: () => find(/^Charge card/), ran: () => api.prepareSplit.mock.calls.length },
  { name: "split payments, confirming a transfer that was just recorded", words: "Confirm $90.00 CAD transfer received",
    before: () => show(splitPanel()), change: () => show(splitPanel(TRANSFER)), button: () => find(/transfer received$/), ran: () => api.confirmTransfer.mock.calls.length },
  { name: "split payments, confirming a refund made in Stripe", words: "Confirm this refund",
    before: () => show(splitPanel(PAID_FIFTY)), change: () => show(splitPanel({ ...PAID_FIFTY, reviewOpen: true, reviews: [{ id: "review", amountCents: 1000, settled: true }] })),
    button: () => byId("split-review-confirm"), ran: () => api.review.mock.calls.length },
  { name: "cancellation fee, after it was prepared", words: "Charge late cancellation fee ($50.00 CAD)",
    before: () => show(feeCard([])), change: () => show(feeCard([fee("ready")])), button: () => find(/^Charge late/), ran: () => api.feeCharge.mock.calls.length },
  { name: "cancellation fee refund, after it was charged", words: "Refund charge",
    before: () => show(feeCard([fee("ready")])), change: () => show(feeCard([fee("succeeded")])), button: () => find(/^Refund charge$/), ran: () => api.feeRefund.mock.calls.length },
];

describe.each(SURFACES)("$name", ({ words, before, change, button, ran }) => {
  it.each(Object.entries(PRESSES))("%s: nothing runs just after the change, and once it is at rest it runs once", async (_name, press) => {
    await before();
    await change();
    await pass(100);
    expect(button()!.textContent).toBe(words);
    await press(button()!);
    expect(ran()).toBe(0);
    expect(button()!.getAttribute("aria-disabled")).toBe("true");
    expect(button()!.disabled, "it left the keyboard order").toBe(false);
    await pass(600);
    await press(button()!);
    expect(ran(), "a refused press did not start the rest again").toBe(0);
    await pass(750);
    expect(button()!.getAttribute("aria-disabled")).toBe("false");
    expect(said()).toContain(`Ready: ${words}`);
    await press(button()!);
    expect(ran()).toBe(1);
  });

  it.each([100, 250, 600])("tapping every %i ms for 6 seconds across the change runs nothing", async every => {
    await before();
    const tap = async () => { const b = button(); if (b && !b.disabled) await PRESSES.finger(b); };
    for (let t = 0; t < 1000; t += every) { await tap(); await pass(every); }
    await change();
    for (let t = 0; t < 6000; t += every) { await tap(); await pass(every); }
    expect(ran()).toBe(0);
    await pass(750);
    await PRESSES.finger(button()!);
    expect(ran()).toBe(1);
  });
});

describe("no payment method is chosen until the person chooses one", () => {
  const record = () => byId("settlement-confirm-null") ?? main();
  const saved = () => [...api.record.mock.calls, ...api.supersede.mock.calls];
  const unavailable = () => {
    expect(chosen()).toEqual([]);
    const button = record()!;
    expect(button.textContent).toBe("Record payment");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled, "it left the keyboard order").toBe(false);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("Choose a payment method first.");
  };

  it.each([
    ["the second Checkout sheet", sheet, NO_CHART, "A linked treatment session is needed to charge a card."],
    ["the second Checkout sheet with a chart and no saved card", sheet, WITH_CHART_NO_CARD, "Card payment needs an authorized saved card."],
    ["Checkout on a completed visit", completed, NO_CHART, "A treatment chart is needed for card checkout."],
    ["Checkout on a completed visit that still owes", completed, STILL_OWES, "A treatment chart is needed for card checkout."],
  ])("%s", async (_name, element, context, whyNoCard) => {
    await loaded(element, context)();
    unavailable();
    expect(host.textContent).toContain(whyNoCard);
    for (const press of Object.values(PRESSES)) {
      await press(record()!);
      await pass(1000);
    }
    expect(saved()).toEqual([]);
    unavailable();
    await choose("paid_cash");
    expect(chosen()).toEqual(["Cash"]);
    expect(host.textContent).not.toContain("Choose a payment method first.");
    await pass(750);
    await PRESSES.finger(byId("settlement-confirm-paid_cash") ?? main()!);
    expect(saved()).toHaveLength(1);
    expect(Object.fromEntries(saved()[0][0])).toMatchObject({ method: "paid_cash" });
  });

  it("a method the person chose stays when the saved card is lost in the open sheet", async () => {
    await show(chartCard(WITH_CARD));
    await choose("paid_cash");
    await show(chartCard(NO_CARD));
    expect(chosen()).toEqual(["Cash"]);
    expect(byId("settlement-confirm-paid_cash")!.textContent).toBe("Confirm payment · $90.00 CAD");
  });

  it("a Card nobody replaced leaves the choice open when the saved card is lost in the open sheet", async () => {
    await show(chartCard(WITH_CARD));
    expect(chosen()).toEqual(["Card"]);
    await show(chartCard(NO_CARD));
    await pass(1000);
    unavailable();
    expect(host.textContent).toContain("Card payment needs an authorized saved card.");
  });
});

describe("from Complete appointment to the second Checkout sheet", () => {
  async function openFirst() {
    api.quote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
    api.state.mockResolvedValue({ paymentState: "chargeable", cardOnFile: null, chartOpenable: true });
    api.context.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(NO_CHART), 900)));
    await show(createElement(DashboardCheckoutEntry, {
      appointmentId: "visit", startsAt: new Date(Date.now() - 60_000).toISOString(), status: "confirmed", paymentState: "chargeable", cardOnFile: null, chartOpenable: true,
    } as Parameters<typeof DashboardCheckoutEntry>[0], null));
    await act(async () => { byId("mark-appointment-complete")!.click(); });
    await pass(1000);
    expect(main()!.textContent).toBe("Complete appointment");
  }

  it.each([100, 250, 600])("tapping the same place every %i ms completes the visit and records no payment", async every => {
    await openFirst();
    for (let t = 0; t < 6000; t += every) {
      const b = main() ?? byId("settlement-confirm-null");
      if (b && !b.disabled) await PRESSES.finger(b);
      await pass(every);
    }
    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(byId("settlement-open-paid_e_transfer")!.getAttribute("aria-pressed"), "nobody chose it").toBe("false");
    expect(api.record).not.toHaveBeenCalled();
    await choose("paid_e_transfer");
    await pass(750);
    await PRESSES.finger(eTransfer()!);
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("a stray tap on a method while the sheet is new does not make the button usable at once", async () => {
    await openFirst();
    await PRESSES.finger(main()!);
    await pass(1000);
    await act(async () => { byId("settlement-open-paid_cash")!.click(); });
    await PRESSES.finger(byId("settlement-confirm-paid_cash")!);
    expect(api.record).not.toHaveBeenCalled();
    await pass(750);
    await PRESSES.finger(byId("settlement-confirm-paid_cash")!);
    expect(Object.fromEntries(api.record.mock.calls[0][0])).toMatchObject({ method: "paid_cash", amount_cents: "9000" });
  });

  it("the person's own amount and next method are usable at once when the sheet has been at rest", async () => {
    await openFirst();
    await PRESSES.finger(main()!);
    await pass(1000);
    await choose("paid_other_external");
    await pass(1000);
    await choose("paid_cash");
    await type(host.querySelector('[data-testid="settlement-amount"]')!, "40.00");
    await PRESSES.Enter(byId("settlement-confirm-paid_cash")!);
    expect(Object.fromEntries(api.record.mock.calls[0][0])).toMatchObject({ method: "paid_cash", amount_cents: "4000" });
  });
});

describe("Checkout on a completed visit", () => {
  it.each(["finger", "Space"])("a press that begins on Loading and ends on Record runs nothing: %s", async how => {
    await checkoutReads(completed)();
    const b = main()!;
    expect(b.textContent).toBe("Loading…");
    await act(async () => { b.dispatchEvent(how === "Space" ? new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }) : new MouseEvent("pointerdown", { bubbles: true })); });
    await reads.context.answer(NO_CHART);
    await pass(3000);
    await act(async () => { b.click(); });
    expect(api.record).not.toHaveBeenCalled();
  });

  it("the person's own amount and next method are usable at once when the dialog has been at rest", async () => {
    await loaded(completed, NO_CHART)();
    await choose("paid_other_external");
    await pass(1000);
    await choose("paid_cash");
    await type(host.querySelector('[data-testid="settlement-amount"]')!, "40.00");
    await PRESSES.Enter(main()!);
    expect(Object.fromEntries(api.record.mock.calls[0][0])).toMatchObject({ method: "paid_cash", amount_cents: "4000" });
  });
});

describe("split payments", () => {
  it("a failed card charge has to rest before the same amount can be charged again", async () => {
    await show(splitPanel());
    await pass(1000);
    api.runSplit.mockResolvedValue({ outcome: "failed", message: "Declined.", state: null });
    await PRESSES.finger(find(/^Charge card/)!);
    expect(api.prepareSplit).toHaveBeenCalledTimes(1);
    await pass(100);
    expect(host.textContent).toContain("Declined.");
    await PRESSES.finger(find(/^Charge card/)!);
    expect(api.prepareSplit).toHaveBeenCalledTimes(1);
    await pass(750);
    await PRESSES.finger(find(/^Charge card/)!);
    expect(api.prepareSplit).toHaveBeenCalledTimes(2);
  });

  it("the person's own amount is usable at once", async () => {
    await show(splitPanel());
    await pass(1000);
    await type(host.querySelector('input[inputmode="decimal"]')!, "50.00");
    await PRESSES.Enter(find(/^Charge card/)!);
    expect(api.prepareSplit).toHaveBeenCalledTimes(1);
  });
});

describe("card confirmation feedback", () => {
  it.each([false, true])("announces processing until the action answers (success %s)", async ok => {
    const charge = held();
    api.execute.mockReturnValue(charge.reply);
    await show(chartCard({ ...WITH_CARD, eligible: false, blockingReasons: ["prepared"], existingAttempts: [attempt("ready")] }));
    await act(async () => { find(/^Run charge$/)!.click(); });
    await pass(750);
    const confirm = byId("ready-confirm-charge")!;
    await PRESSES.finger(confirm);
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(said()).toContain("Running charge...");
    expect(host.querySelector(".hone-check-draw")).toBeNull();
    await charge.answer(ok
      ? { ok, stripePaymentIntentId: "pi_test", stripeChargeId: "ch_test" }
      : { ok, outcome: "blocked", error: "Charge blocked" });
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll(".hone-check-draw")).toHaveLength(ok ? 1 : 0);
    expect(host.textContent).toContain(ok ? "Paid" : "Charge blocked");
    expect(said()).not.toContain("Running charge...");
  });

  it("does not replay the confirmation when reopening a paid visit", async () => {
    await show(chartCard({ ...WITH_CARD, eligible: false, blockingReasons: ["paid"], existingAttempts: [attempt("succeeded")] }));
    expect(said()).toContain("Paid");
    expect(host.querySelector(".hone-check-draw")).toBeNull();
  });
});
