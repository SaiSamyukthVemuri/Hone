import { describe, expect, it } from "vitest";
import { checkInvoice, type BillingInvoice, type InvoiceExpectation } from "@/lib/subscriptions/invoice-check";
import { taxed, taxOff, untaxed } from "./helpers/fake-billing-client";

// The amounts marked "sandbox" are what Stripe Tax put on real test-mode invoices for the Solo price, 23 December 2026.
// The registrations behind them were made up for the test.
const EXPECTED: InvoiceExpectation = {
  live: false, subscription: "sub_a", customer: "cus_a",
  terms: { price: "price_solo", currency: "usd", amount: 4900, discount: 0 },
};
const head = {
  id: "in_a", live: false, subscription: "sub_a", customer: "cus_a", reason: "subscription_create", status: "paid",
  finalizationError: null, created: 1_800_000_000, periodStart: 1_800_000_000, currency: "usd", price: "price_solo",
};
const plain = (over: Partial<BillingInvoice> = {}): BillingInvoice => ({ ...head, ...untaxed(), ...over });
const withTax = (amounts: number[], over: Partial<BillingInvoice> = {}, reason?: string): BillingInvoice =>
  ({ ...head, ...taxed(4900, amounts, reason), ...over });
const zero = (reason: string | null, place = { country: "US", state: "TX" }) =>
  withTax([0], { place, taxes: [{ amount: 0, behavior: "exclusive", reason, tax: null }] });

describe("checkInvoice accepts what the plan and Stripe Tax add up to", () => {
  it.each([
    ["Ontario, 13% HST (sandbox)", [637]],
    ["Alberta, 5% GST (sandbox)", [245]],
    ["British Columbia, GST and PST (sandbox)", [245, 343]],
    ["Quebec, GST and QST (sandbox)", [245, 489]],
    ["Saskatchewan, GST and PST (sandbox)", [245, 294]],
    ["New York City sales tax (sandbox)", [435]],
  ])("%s", (_place, amounts) => {
    expect(checkInvoice(withTax(amounts), EXPECTED)).toEqual({ ok: true, settled: true, concern: null });
  });

  it("no tax in a place without sales tax", () => {
    expect(checkInvoice(plain(), EXPECTED)).toEqual({ ok: true, settled: true, concern: null });
  });

  it("the base amount and the discount are inputs, so an agreed price is checked the same way", () => {
    const terms = { price: "price_solo", currency: "usd", amount: 4900, discount: 2450 };
    const half = withTax([319], { discount: 2450, total: 2769, amountPaid: 2769, collected: 2769 });
    expect(checkInvoice(half, { ...EXPECTED, terms })).toEqual({ ok: true, settled: true, concern: null });
    expect(checkInvoice(half, EXPECTED)).toEqual({ ok: false, reason: "unrecognized_discount" });
    expect(checkInvoice(withTax([637]), { ...EXPECTED, terms })).toEqual({ ok: false, reason: "unrecognized_discount" });
  });
});

describe("checkInvoice refuses each wrong part by name, with everything else right", () => {
  it.each<[string, Partial<BillingInvoice>, string]>([
    ["live and test mixed up", { live: true }, "wrong_mode"],
    ["another subscription", { subscription: "sub_b" }, "subscription_not_recognized"],
    ["another customer", { customer: "cus_b" }, "subscription_not_recognized"],
    ["no customer", { customer: null }, "subscription_not_recognized"],
    ["another price", { price: "price_other" }, "unrecognized_price"],
    ["two lines, so no single price", { price: null }, "unrecognized_price"],
    ["another currency", { currency: "cad" }, "unrecognized_currency"],
    ["a base amount above the plan", { subtotal: 5000, total: 5637, amountPaid: 5637, collected: 5637 }, "unrecognized_amount"],
    ["a base amount below the plan, topped up to the same total", { subtotal: 4800, taxes: [{ amount: 737, behavior: "exclusive", reason: "standard_rated", tax: null }] }, "unrecognized_amount"],
    ["a discount nobody authorised", { discount: 100, total: 5437, amountPaid: 5437, collected: 5437 }, "unrecognized_discount"],
    ["tax inside the price", { taxes: [{ amount: 637, behavior: "inclusive", reason: "standard_rated", tax: null }] }, "unrecognized_tax"],
    ["a negative tax line", { taxes: [{ amount: 700, behavior: "exclusive", reason: "standard_rated", tax: null }, { amount: -63, behavior: "exclusive", reason: "standard_rated", tax: null }] }, "unrecognized_tax"],
    ["a tax line that Stripe Tax did not make", { automaticTax: { enabled: false, status: null } }, "unrecognized_tax"],
    ["a total its parts do not reach", { total: 5538, amountPaid: 5538, collected: 5538 }, "unrecognized_total"],
    ["a total without the tax", { total: 4900, amountPaid: 4900, collected: 4900 }, "unrecognized_total"],
  ])("%s", (_part, over, reason) => {
    expect(checkInvoice(withTax([637], over), EXPECTED)).toEqual({ ok: false, reason });
  });

  it("an unknown plan is refused even when the price ids agree on nothing", () => {
    expect(checkInvoice(plain({ price: null }), { ...EXPECTED, terms: null })).toEqual({ ok: false, reason: "unrecognized_price" });
  });
});

describe("checkInvoice says whether the money really came in", () => {
  it.each<[string, Partial<BillingInvoice>, boolean]>([
    ["paid by card in full", {}, true],
    ["part from the credit balance (sandbox)", { creditUsed: 2000, amountPaid: 3537, collected: 3537 }, true],
    ["all from the credit balance (sandbox)", { creditUsed: 5537, amountPaid: 0, collected: 0 }, true],
    ["a credit note before payment (sandbox)", { creditNotes: 1000, amountPaid: 4537, collected: 4537 }, true],
    ["an older debt collected with it (sandbox)", { creditUsed: -5537, amountPaid: 11074, collected: 11074 }, true],
    ["still open", { status: "open", amountPaid: 0, collected: 0 }, false],
    ["paid status, no payment behind it", { collected: 0 }, false],
    ["paid status, less than the total", { amountPaid: 4900, collected: 4900 }, false],
    ["less than the total by more than the credit", { creditUsed: 600, amountPaid: 4900, collected: 4900 }, false],
    ["written off", { status: "uncollectible" }, false],
  ])("%s", (_case, over, settled) => {
    expect(checkInvoice(withTax([637], over), EXPECTED)).toEqual({ ok: true, settled, concern: null });
  });
});

describe("checkInvoice keeps Stripe's reason when no tax was added", () => {
  it.each(["customer_exempt", "not_subject_to_tax", "product_exempt", "product_exempt_holiday", "reverse_charge", "zero_rated"])(
    "%s is a normal result", (reason) => {
      expect(checkInvoice(zero(reason), EXPECTED)).toEqual({ ok: true, settled: true, concern: null });
    });

  it.each([["not_collecting", "not_collecting"], ["not_supported", "not_supported"], ["standard_rated", "standard_rated"], [null, "unknown"]])(
    "%s is accepted and reported with the place only", (reason, said) => {
      expect(checkInvoice(zero(reason), EXPECTED)).toEqual({
        ok: true, settled: true, concern: { kind: "tax_not_collected", reason: said, country: "US", state: "TX" },
      });
    });

  it("one province's tax collected and the other not registered is reported too", () => {
    const invoice = withTax([245, 0], { taxes: [
      { amount: 245, behavior: "exclusive", reason: "standard_rated", tax: null }, { amount: 0, behavior: "exclusive", reason: "not_collecting", tax: null },
    ], place: { country: "CA", state: "BC" } });
    expect(checkInvoice(invoice, EXPECTED)).toMatchObject({ ok: true, concern: { reason: "not_collecting", country: "CA", state: "BC" } });
  });

  it("automatic tax with no result at all is reported", () => {
    expect(checkInvoice(withTax([]), EXPECTED)).toMatchObject({ ok: true, concern: { kind: "tax_not_collected", reason: "unknown" } });
  });

  it("an invoice with automatic tax switched off is accepted and reported", () => {
    expect(checkInvoice({ ...head, ...taxOff() }, EXPECTED)).toEqual({ ok: true, settled: true, concern: { kind: "tax_off", status: "off" } });
  });

  it.each([["requires_location_inputs", "requires_location_inputs"], ["failed", "failed"], ["a_new_stripe_status", "a_new_stripe_status"], [null, "unknown"]])(
    "tax status %s never costs a customer who paid correctly the studio, and is reported", (status, said) => {
      const automaticTax = { enabled: true, status };
      const concern = { kind: "tax_off", status: said };
      expect(checkInvoice(withTax([637], { automaticTax }), EXPECTED)).toEqual({ ok: true, settled: true, concern });
      expect(checkInvoice({ ...head, ...taxOff(), automaticTax }, EXPECTED)).toEqual({ ok: true, settled: true, concern });
      expect(checkInvoice(withTax([637], { automaticTax, total: 5538, amountPaid: 5538, collected: 5538 }), EXPECTED)).toEqual({ ok: false, reason: "unrecognized_total" });
      expect(checkInvoice(withTax([637], { automaticTax, price: "price_other" }), EXPECTED)).toEqual({ ok: false, reason: "unrecognized_price" });
    });
});
