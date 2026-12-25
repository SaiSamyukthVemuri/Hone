import { beforeEach, expect, it, vi } from "vitest";

// What the real billing client reads from a Stripe invoice. The three bodies are cut from test-mode invoices of
// 23 December 2026 (made-up registrations); ids are replaced.
const invoice = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    invoices = { retrieve: invoice };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { checkInvoice } from "@/lib/subscriptions/invoice-check";

const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" });
const paid = (amount_paid: number) => ({ data: [{ status: "paid", amount_paid, currency: "usd", payment: { type: "payment_intent" } }] });
const body = (over: Record<string, unknown>) => ({
  id: "in_a", livemode: false, customer: "cus_a", billing_reason: "subscription_cycle", status: "paid", created: 1, currency: "usd",
  parent: { subscription_details: { subscription: "sub_a" } }, subtotal: 4900, total_discount_amounts: [],
  lines: { has_more: false, data: [{ pricing: { price_details: { price: "price_solo" } } }] },
  starting_balance: 0, ending_balance: 0, pre_payment_credit_notes_amount: 0, ...over,
});
const line = (amount: number, tax_type = "gst", state: string | null = null) => ({
  amount, tax_behavior: "exclusive", taxability_reason: "standard_rated", taxable_amount: 4900, type: "tax_rate_details", tax_rate_details: { tax_rate: { id: "txr_a", country: "CA", state, tax_type } },
});
const expected = {
  live: false, subscription: "sub_a", customer: "cus_a",
  terms: { price: "price_solo", currency: "usd", amount: 4900, discount: 0 },
};
beforeEach(() => { invoice.mockReset(); });

it("a renewal in British Columbia, part paid from the credit balance", async () => {
  invoice.mockResolvedValue(body({
    total: 5488, total_taxes: [line(245), line(343, "pst", "BC")], automatic_tax: { enabled: true, status: "complete", disabled_reason: null },
    customer_address: { country: "CA", state: "BC", postal_code: "V5Y 1V4", line1: "453 W 12th Ave" },
    starting_balance: -2000, amount_paid: 3488, payments: paid(3488),
  }));
  const read = await client.readInvoice("in_a");
  expect(read).toMatchObject({
    subtotal: 4900, discount: 0, total: 5488, creditUsed: 2000, creditNotes: 0, amountPaid: 3488, collected: 3488,
    taxes: [{ amount: 245, behavior: "exclusive", reason: "standard_rated", tax: "CA/gst" }, { amount: 343, behavior: "exclusive", reason: "standard_rated", tax: "CA-BC/pst" }],
    automaticTax: { enabled: true, status: "complete" }, place: { country: "CA", state: "BC" },
  });
  expect(invoice).toHaveBeenCalledWith("in_a", { expand: ["payments", "total_taxes.tax_rate_details.tax_rate"] });
  expect(JSON.stringify(read)).not.toMatch(/12th Ave|V5Y/);
  expect(checkInvoice(read, expected)).toEqual({ ok: true, settled: true, concern: null });
});

it("a renewal after Stripe switched tax off because the address was gone", async () => {
  invoice.mockResolvedValue(body({
    total: 4900, total_taxes: [], customer_address: null, amount_paid: 4900, payments: paid(4900),
    automatic_tax: { enabled: false, status: null, disabled_reason: "finalization_requires_location_inputs" },
  }));
  const read = await client.readInvoice("in_a");
  expect(read.automaticTax).toEqual({ enabled: false, status: null });
  expect(checkInvoice(read, expected)).toEqual({ ok: true, settled: true, concern: { kind: "tax_off", status: "off" } });
});

it("a renewal with a coupon", async () => {
  invoice.mockResolvedValue(body({
    total: 2769, total_discount_amounts: [{ amount: 2450, discount: "di_a" }], total_taxes: [line(319)], customer_address: null,
    automatic_tax: { enabled: true, status: "complete", disabled_reason: null }, amount_paid: 2769, payments: paid(2769),
  }));
  const read = await client.readInvoice("in_a");
  expect(read).toMatchObject({ discount: 2450, coupon: null });
  expect(checkInvoice(read, expected)).toEqual({ ok: false, reason: "unrecognized_discount" });
});

const untaxed = { total_taxes: [], customer_address: null, automatic_tax: { enabled: true, status: "complete", disabled_reason: null } };
it("asks for the coupon only when there is a discount, and reads its id", async () => {
  invoice.mockResolvedValue(body({ total: 4900, amount_paid: 4900, payments: paid(4900), ...untaxed }));
  expect((await client.readInvoice("in_a")).coupon).toBeNull();
  expect(invoice).toHaveBeenCalledTimes(1);
  for (const coupon of ["hone_1usd_solo_3m", { id: "hone_1usd_solo_3m" }]) {
    invoice.mockImplementation(async (_id: string, { expand }: { expand: string[] }) => body({
      total: 100, amount_paid: 100, payments: paid(100), ...untaxed,
      total_discount_amounts: [{ amount: 4800, discount: expand.includes("total_discount_amounts.discount") ? { id: "di_a", source: { type: "coupon", coupon } } : "di_a" }],
    }));
    expect(await client.readInvoice("in_a")).toMatchObject({ discount: 4800, coupon: "hone_1usd_solo_3m" });
  }
});
