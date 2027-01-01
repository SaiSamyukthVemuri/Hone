// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";

// The checkout button may only run what the person read on it. Each read is held open here, so a press can land at any moment.
const { complete, waive, record, loadQuote, loadState } = vi.hoisted(() => ({
  complete: vi.fn(), waive: vi.fn(), record: vi.fn(), loadQuote: vi.fn(), loadState: vi.fn(),
}));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: loadQuote, getDashboardCheckoutStateAction: loadState }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: waive, recordAppointmentSettlementAction: record }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: ({ initialMethod }: { initialMethod?: string }) => createElement("div", { "data-testid": "next-step", "data-method": initialMethod }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Reply = { answer: (value: unknown) => Promise<void>; fail: () => Promise<void> };
const NO_CARD = { paymentState: "chargeable", cardOnFile: "no_card", chartOpenable: true };
const CARD = { paymentState: "chargeable", cardOnFile: "card_on_file", chartOpenable: true };
const CARD_UNKNOWN = { paymentState: "chargeable", cardOnFile: "unavailable", chartOpenable: true };
const NINETY = { referenceCents: 9000, currency: "cad" };

let host: HTMLDivElement;
let root: Root;
let prices: Reply[];
let states: Reply[];

function heldOpen(into: Reply[]) {
  return () => new Promise((resolve, reject) => {
    into.push({
      answer: value => act(async () => { resolve(value); }),
      fail: () => act(async () => { reject(new Error("offline")); }),
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  prices = [];
  states = [];
  loadQuote.mockImplementation(heldOpen(prices));
  loadState.mockImplementation(heldOpen(states));
  complete.mockResolvedValue({ ok: true });
  record.mockResolvedValue({ ok: true, code: "recorded", message: "ok", settlementId: "st" });
  waive.mockResolvedValue({ ok: true, message: "Visit completed and fee waived." });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const main = () => host.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!;
const named = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
const usable = () => !main().disabled && main().getAttribute("aria-disabled") !== "true";
const said = () => [...host.querySelectorAll('[role="status"]')].map(n => n.textContent).join(" | ");
const nextStep = () => host.querySelector('[data-testid="next-step"]');
const down = () => act(async () => { main().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
const up = () => act(async () => {
  main().dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  main().click();
});
const press = async () => { await down(); await up(); };
const enter = (repeat = false) => act(async () => {
  const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, repeat });
  if (main().dispatchEvent(key)) main().click();
});
const pick = (label: string) => act(async () => { named(label).click(); });
const picks = () => [...host.querySelectorAll('fieldset button[aria-pressed="true"]')].map(b => b.textContent);
const type = (field: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>(field)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const nothingRan = () => {
  expect(record, "a payment was recorded").not.toHaveBeenCalled();
  expect(waive, "a fee was waived").not.toHaveBeenCalled();
  expect(complete, "the visit was completed").not.toHaveBeenCalled();
};

const render = (card: CardOnFileStatus, paymentState: AppointmentPaymentState) => act(async () => root.render(createElement(DashboardCheckoutEntry, {
  appointmentId: "visit", startsAt: new Date(Date.now() - 60_000).toISOString(), status: "confirmed",
  paymentState, cardOnFile: card, chartOpenable: true,
} as Parameters<typeof DashboardCheckoutEntry>[0], null)));
async function open(card: CardOnFileStatus = "no_card", paymentState: AppointmentPaymentState = "chargeable") {
  await render(card, paymentState);
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="mark-appointment-complete"]')!.click(); });
}
async function openLoaded(state: unknown = NO_CARD, price: unknown = NINETY, card?: CardOnFileStatus) {
  await open(card);
  await states[0].answer(state);
  await prices[0].answer(price);
  await pass(1000);
}

describe("a press that was not meant for the new words", () => {
  it("records nothing when it lands just after the price arrives", async () => {
    await open();
    await states[0].answer(NO_CARD);
    await pass(400);
    await prices[0].answer(NINETY);
    await pass(100);
    await press();
    nothingRan();
  });

  it("records nothing when the finger goes down before the price arrives and comes up after, however long it is held", async () => {
    await open();
    await states[0].answer(NO_CARD);
    await down();
    await prices[0].answer(NINETY);
    await pass(3000);
    await up();
    nothingRan();
  });

  it("records nothing when Enter is held down through the change", async () => {
    await open();
    await states[0].answer(NO_CARD);
    await enter();
    await prices[0].answer(NINETY);
    await pass(1000); // the slowest keyboard setting waits this long before a held key repeats
    for (let i = 0; i < 40; i++) { await enter(true); await pass(33); }
    nothingRan();
  });

  it("records nothing while an impatient person keeps tapping, and works once they stop and read", async () => {
    await open();
    await states[0].answer(NO_CARD);
    for (let i = 0; i < 3; i++) { await press(); await pass(300); }
    await prices[0].answer(NINETY);
    for (let i = 0; i < 6; i++) { await pass(300); await press(); }
    nothingRan();
    await pass(1000);
    expect(main().textContent).toBe("Record $90.00 CAD");
    await press();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("does not continue to card when a card is found under a press meant for Record", async () => {
    await openLoaded();
    expect(main().textContent).toBe("Record $90.00 CAD");
    await pass(5000);
    await down();
    await states[1].answer(CARD);
    expect(main().textContent).toBe("Continue to card · $90.00 CAD");
    await up();
    nothingRan();
    await pass(1000);
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()?.getAttribute("data-method")).toBe("stripe");
  });
});

describe("Complete appointment never turns into a payment by itself", () => {
  it("stays Complete appointment, with nothing chosen, when a later check finds no saved card", async () => {
    await openLoaded(CARD_UNKNOWN, NINETY, "unavailable");
    expect(main().textContent).toBe("Complete appointment");
    await pass(5000);
    await states[1].answer(NO_CARD);
    await pass(2000);
    expect(picks()).toEqual([]);
    expect(main().textContent).toBe("Complete appointment");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
    expect(nextStep()!.getAttribute("data-method")).toBeNull();
  });

  it("is offered when the price takes too long, and a late price leaves it alone until a method is chosen", async () => {
    await open();
    await states[0].answer(NO_CARD);
    await pass(3000);
    expect(usable()).toBe(false);
    await pass(7000);
    await pass(1000);
    expect(main().textContent).toBe("Complete appointment");
    expect(usable()).toBe(true);
    expect(said()).toContain("No fee could be confirmed for this visit");
    await prices[0].answer(NINETY);
    await pass(2000);
    expect(host.querySelector<HTMLInputElement>('[data-testid="checkout-final-fee"]')?.value).toBe("90.00");
    expect(main().textContent).toBe("Complete appointment");
    await pick("E-transfer");
    expect(main().textContent).toBe("Record $90.00 CAD");
    await press();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("completes without a payment when pressed after the wait, with the late price on screen", async () => {
    await open();
    await pass(10_000);
    await pass(1000);
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
  });

  it("does not record e-transfer for a person who chose Card when a late answer says there is no card", async () => {
    await open("card_on_file");
    await pick("Card");
    await pass(10_000);
    await pass(1000);
    expect(usable()).toBe(true);
    expect(main().textContent).toBe("Continue to card");
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await pass(2000);
    expect(main().textContent).toBe("Complete appointment");
    await press();
    expect(record).not.toHaveBeenCalled();
  });
});

describe("Card is never swapped for another method that records", () => {
  it.each([
    ["picked", "before the price"], ["picked", "after the price"], ["preselected", "before the price"], ["preselected", "after the price"],
  ])("Card %s, no saved card found %s: nothing is selected, it says why, and it asks", async (how, when) => {
    await open("card_on_file");
    if (how === "picked") await pick("Card");
    expect(picks()).toEqual(["Card"]);
    if (when === "before the price") await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    if (when === "after the price") await states[0].answer(NO_CARD);
    await pass(1000);
    expect(picks()).toEqual([]);
    expect(said()).toContain("Card is not available. This client has no saved card. Choose a payment method.");
    expect(main().textContent).toBe("Complete appointment");
    await pass(5000);
    await states[1].answer(NO_CARD);
    await pass(1000);
    expect(picks(), "a later check chose a method").toEqual([]);
    await pick("Cash");
    expect(said()).not.toContain("Card is not available");
    expect(main().textContent).toBe("Record $90.00 CAD");
    await press();
    expect(Object.fromEntries(record.mock.calls[0][0])).toMatchObject({ method: "paid_cash" });
  });

  it("completing without choosing again records nothing and does not open the next sheet on e-transfer", async () => {
    await open("card_on_file");
    await pick("Card");
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await pass(1000);
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
    expect(nextStep()!.getAttribute("data-method")).toBeNull();
  });

  it.each([[null, null], ["Cash", "paid_cash"]])("the next sheet gets only a method the person picked: %s", async (own, carried) => {
    await open();
    await states[0].answer(NO_CARD);
    await prices[0].answer({ ...NINETY, splitEnabled: true });
    await pass(1000);
    expect(picks()).toEqual(["E-transfer"]);
    if (own) await pick(own);
    expect(main().textContent).toBe("Complete appointment");
    await press();
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
    expect(nextStep()!.getAttribute("data-method")).toBe(carried);
  });
});

describe("words that changed while the tab was hidden", () => {
  it("rest again when the tab is shown", async () => {
    const tab = vi.spyOn(document, "visibilityState", "get");
    const show = (state: DocumentVisibilityState) => act(async () => { tab.mockReturnValue(state); document.dispatchEvent(new Event("visibilitychange")); });
    try {
      await open();
      await show("hidden");
      await states[0].answer(NO_CARD);
      await prices[0].answer(NINETY);
      await pass(5000);
      await show("visible");
      expect(main().textContent).toBe("Record $90.00 CAD");
      await press();
      nothingRan();
      await pass(1000);
      await press();
      expect(record).toHaveBeenCalledTimes(1);
    } finally {
      tab.mockRestore();
    }
  });
});

describe("a visit that turns out to have its payment already", () => {
  it.each(["paid_e_transfer", "waived"])("Complete appointment sends nothing else when the page learns of a full refund, with %s chosen", async chosen => {
    await openLoaded();
    if (chosen === "waived") {
      await pick("Waive fee");
      await type('[data-testid="checkout-fee-reason"]', "Courtesy");
    }
    await render("no_card", "refunded_full");
    await pass(1000);
    expect(main().textContent).toBe("Complete appointment");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(waive).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
  });

  it.each(["paid", "processing", "settled_e_transfer", "settled_owing", "refunded_full"])("offers no payment when the payment status says %s", async paymentState => {
    await open();
    await states[0].answer({ ...NO_CARD, paymentState });
    await prices[0].answer(NINETY);
    await pass(1000);
    expect(main().textContent).toBe("Complete appointment");
    expect(host.textContent).toContain("This visit already has a payment record.");
    expect(host.querySelector('[data-testid="settlement-open-paid_cash"]')).toBeNull();
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
  });

  it("reads the price again when it is opened again", async () => {
    await open();
    await states[0].answer({ ...NO_CARD, paymentState: "settled_cash" });
    await pick("Cancel");
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="mark-appointment-complete"]')!.click(); });
    expect(main().textContent).toBe("Checking price…");
    await states[1].answer(NO_CARD);
    await prices[1].answer(NINETY);
    await pass(1000);
    expect(main().textContent).toBe("Record $90.00 CAD");
  });
});

it("the button is only as wide as its words, so it does not reach over the button of the next sheet", async () => {
  await open();
  expect(main().className).not.toMatch(/min-w-/);
});

describe("while the first reads are open", () => {
  it.each(["price first", "payment state first"])("waits for both, %s, says so, and keeps Cancel", async order => {
    await open();
    expect(main().textContent).toBe("Checking price…");
    expect(usable()).toBe(false);
    expect(said()).toContain("Loading visit fee…");
    await (order === "price first" ? prices[0].answer(NINETY) : states[0].answer(NO_CARD));
    await pass(2000);
    expect(main().textContent).toBe("Checking price…");
    await press();
    await enter();
    nothingRan();
    await (order === "price first" ? states[0].answer(NO_CARD) : prices[0].answer(NINETY));
    expect(main().textContent).toBe("Record $90.00 CAD");
    expect(usable()).toBe(false);
    expect(said()).not.toContain("Ready:");
    await pass(1000);
    expect(usable()).toBe(true);
    expect(said()).toContain("Ready: Record $90.00 CAD");
    await pick("Cash");
    expect(said()).not.toContain("Ready:");
  });

  it("keeps the button focusable, so a keyboard user does not lose their place", async () => {
    await open();
    main().focus();
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await pass(1000);
    expect(document.activeElement).toBe(main());
    await enter();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it.each(["price", "payment state", "both"])("becomes usable with a true label when the %s read fails", async which => {
    await open();
    await (which === "price" ? states[0].answer(NO_CARD) : states[0].fail());
    await (which === "payment state" ? prices[0].answer(NINETY) : prices[0].fail());
    await pass(1000);
    expect(usable()).toBe(true);
    expect(main().textContent).toBe(which === "payment state" ? "Record $90.00 CAD" : "Complete appointment");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(which === "payment state" ? 1 : 0);
  });

  it("Cancel closes, and answers and time limits from the closed dialog do not reach the next one", async () => {
    await open();
    await pass(7000);
    await pick("Cancel");
    expect(main()).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="mark-appointment-complete"]')!.click(); });
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await pass(4000);
    expect(main().textContent).toBe("Checking price…");
    await press();
    nothingRan();
    await states[1].answer(NO_CARD);
    await prices[1].answer({ referenceCents: 12000, currency: "cad" });
    await pass(1000);
    expect(main().textContent).toBe("Record $120.00 CAD");
  });
});

describe("every outcome still works", () => {
  it("records once on a double click", async () => {
    await openLoaded();
    await press();
    if (main()) await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("is usable at once after the person's own choice or amount", async () => {
    await openLoaded(CARD, NINETY, "card_on_file");
    await pick("Cash");
    expect(usable()).toBe(true);
    const received = host.querySelector<HTMLInputElement>('[data-testid="settlement-amount"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(received, "40.00");
      received.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(main().textContent).toBe("Record $40.00 CAD");
    await press();
    expect(Object.fromEntries(record.mock.calls[0][0])).toMatchObject({ method: "paid_cash", amount_cents: "4000" });
  });

  it("a zero fee visit completes with no payment and no next step", async () => {
    await openLoaded(NO_CARD, { referenceCents: 0, currency: "cad" });
    expect(said()).toContain("No payment due");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).toBeNull();
  });

  it("a waiver chosen while loading is kept, needs its reason, and is saved once", async () => {
    await open();
    await pick("Waive fee");
    await states[0].answer(NO_CARD);
    await prices[0].answer(NINETY);
    await press();
    nothingRan();
    await pass(1000);
    expect(main().textContent).toBe("Confirm waiver");
    await press();
    expect(host.textContent).toContain("Enter a reason for the fee waiver.");
    const reason = host.querySelector<HTMLInputElement>('[data-testid="checkout-fee-reason"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reason, "Courtesy");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press();
    expect(waive).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it("with split payments on it completes and opens the full checkout", async () => {
    await openLoaded(NO_CARD, { ...NINETY, splitEnabled: true });
    expect(main().textContent).toBe("Complete appointment");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()).not.toBeNull();
  });

  it("a saved card completes and goes on to the card step", async () => {
    await openLoaded(CARD, NINETY, "card_on_file");
    expect(main().textContent).toBe("Continue to card · $90.00 CAD");
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(nextStep()?.getAttribute("data-method")).toBe("stripe");
  });

  it("a visit that already has its payment reads nothing and is usable at once", async () => {
    await open("no_card", "refunded_full");
    expect(loadQuote).not.toHaveBeenCalled();
    expect(main().textContent).toBe("Complete appointment");
    expect(usable()).toBe(true);
    await press();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });
});
