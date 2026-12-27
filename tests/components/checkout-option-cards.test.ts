// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutFeeFields, WaiverFeeFields, createCheckoutFeeDraft } from "@/components/checkout-fee-fields";
import { CheckoutMethodPicker } from "@/components/checkout-method-picker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const show = (el: ReturnType<typeof h>) => act(() => root.render(el));
const byId = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const words = (el: Element, attribute: string) =>
  (el.getAttribute(attribute) ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)!.textContent).join(" ");

describe("payment choices are option cards", () => {
  const picker = (over: Record<string, unknown> = {}) => h(CheckoutMethodPicker, { method: "stripe", onSelect: vi.fn(), isOwner: true, ...over } as never);

  it("names a choice by its label alone and describes the card with the saved card", () => {
    show(picker({ savedCard: "Visa ending in 4242" }));
    const card = byId("settlement-open-stripe");
    expect(words(card, "aria-labelledby")).toBe("Card");
    expect(words(card, "aria-describedby")).toBe("Saved card: Visa ending in 4242");
    expect(card.getAttribute("aria-pressed")).toBe("true");
    expect(byId("settlement-open-paid_cash").getAttribute("aria-pressed")).toBe("false");
  });

  it("a closed card choice says why on the choice itself, once, and cannot be picked", () => {
    const onSelect = vi.fn();
    const reason = "A treatment chart is needed for card checkout.";
    show(picker({ method: "paid_cash", stripeUnavailable: reason, savedCard: "Visa ending in 4242", onSelect }));
    const card = byId("settlement-open-stripe");
    expect(card.disabled).toBe(true);
    expect(words(card, "aria-describedby")).toBe(reason);
    expect(host.textContent!.split(reason)).toHaveLength(2);
    expect(host.textContent).not.toContain("4242");
    act(() => card.click());
    expect(onSelect).not.toHaveBeenCalled();
    act(() => byId("settlement-open-still_owes").click());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("still_owes");
  });

  it("every choice is closed while a payment is being recorded", () => {
    const onSelect = vi.fn();
    show(picker({ disabled: true, onSelect }));
    const choices = [...host.querySelectorAll("button")];
    expect(choices.length).toBeGreaterThan(3);
    for (const b of choices) expect(b.matches(":disabled")).toBe(true);
  });
});

describe("what is owed is read first", () => {
  const HST = { kind: "taxed", label: "HST", rateMilliPct: 13000 } as const;
  const fields = (over: Record<string, unknown> = {}) =>
    h(CheckoutFeeFields, { draft: createCheckoutFeeDraft(9000), onChange: vi.fn(), currency: "cad", showReceived: true, saleTax: HST, ...over } as never);
  const due = () => host.querySelector('[data-testid="checkout-amount-due"]');

  it("the amount due, with tax, comes before every field", () => {
    show(fields());
    expect(due()!.textContent).toBe("Amount due$101.70 CAD");
    expect(due()!.compareDocumentPosition(host.querySelector("input")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("an amount that cannot be worked out is not drawn as zero", () => {
    show(fields({ saleTax: { kind: "refused", message: "Tax for this visit can't be worked out." } }));
    expect(due()!.textContent).toBe("Amount dueNot available");
    show(fields({ draft: { ...createCheckoutFeeDraft(9000), finalFee: "abc" } }));
    expect(due()!.textContent).toBe("Amount dueNot available");
  });

  it("stays off where the tax is not known to the form", () => {
    show(fields({ saleTax: null, showDue: false }));
    expect(due()).toBeNull();
  });

  it("a waived visit shows nothing due, once, before the reason", () => {
    show(h(WaiverFeeFields, { referenceCents: 9000, reason: "", onReasonChange: vi.fn(), currency: "cad" }));
    expect(due()!.textContent).toBe("Amount due$0.00 CADNo payment will be taken.");
    expect(host.textContent!.split("$0.00 CAD")).toHaveLength(2);
  });
});
