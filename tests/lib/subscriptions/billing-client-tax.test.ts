import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

// What the real billing client asks of Stripe about tax. Synthetic ids; no request leaves the process.
const ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" } as const;
const stripe = new Stripe("sk_test_unit");
const [subscriptions, invoices, configurations] = [stripe.subscriptions, stripe.invoices, stripe.billingPortal.configurations].map((r) => Object.getPrototypeOf(r));
const update = vi.fn();
const list = vi.fn();
const subs = vi.fn();
const preview = vi.fn();
const portal = vi.fn();
const customer = vi.fn();
const read = vi.fn();
beforeEach(() => {
  vi.spyOn(subscriptions, "update").mockImplementation(update);
  vi.spyOn(subscriptions, "list").mockImplementation(subs);
  vi.spyOn(invoices, "list").mockImplementation(list);
  vi.spyOn(invoices, "createPreview").mockImplementation(preview);
  vi.spyOn(configurations, "retrieve").mockImplementation(portal);
  vi.spyOn(Object.getPrototypeOf(stripe.customers), "retrieve").mockImplementation(customer);
  vi.spyOn(invoices, "retrieve").mockImplementation(read);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const mock of [update, list, subs, preview, portal, customer, read]) mock.mockReset();
});
const client = createBillingStripeClient(ENV);
const refused = (code: string) => new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code, message: "refused" });

describe("turning automatic tax on again", () => {
  it("changes nothing else, and sends no key, so an old refusal is never repeated after the address was corrected", async () => {
    update.mockResolvedValue({ id: "sub_1", automatic_tax: { enabled: true } });
    expect(await client.turnTaxOn("sub_1")).toBe("on");
    expect(update.mock.calls).toEqual([["sub_1", { automatic_tax: { enabled: true } }, undefined]]);
  });

  it("tells an address without a place from every other refusal", async () => {
    update.mockRejectedValueOnce(refused("customer_tax_location_invalid"));
    expect(await client.turnTaxOn("sub_1")).toBe("no_place");
    update.mockRejectedValueOnce(refused("resource_missing"));
    await expect(client.turnTaxOn("sub_1")).rejects.toThrow("refused");
    update.mockRejectedValueOnce(new Error("no answer"));
    await expect(client.turnTaxOn("sub_1")).rejects.toThrow("no answer");
  });

  it("is not believed when Stripe answers with tax still off", async () => {
    update.mockResolvedValue({ id: "sub_1", automatic_tax: { enabled: false } });
    await expect(client.turnTaxOn("sub_1")).rejects.toThrow("Automatic tax unconfirmed");
  });
});

// The four answers Stripe gave in its test mode for a customer: supported, not_collecting, unrecognized_location, and its own failure.
it.each([["supported", true], ["not_collecting", true], ["unrecognized_location", false]])("an address that Stripe calls %s gives a place: %s", async (automatic_tax, place) => {
  customer.mockResolvedValue({ id: "cus_1", tax: { automatic_tax } });
  expect(await client.hasTaxPlace("cus_1")).toBe(place);
  expect(customer).toHaveBeenCalledWith("cus_1", { expand: ["tax"] });
});

it.each([["could not say", { tax: { automatic_tax: "failed" } }], ["said nothing", {}], ["deleted the customer", { deleted: true }]])(
  "nothing is decided about the address when Stripe %s", async (_what, answer) => {
    customer.mockResolvedValue({ id: "cus_1", ...answer });
    await expect(client.hasTaxPlace("cus_1")).rejects.toThrow("Tax location unconfirmed");
  });

// starting_balance is what the customer had before: a credit is below zero. As read from test mode on 24 Dec 2026.
it.each([
  ["all of it", { starting_balance: -5537, ending_balance: 0, amount_paid: 0 }, 5537], ["a part", { starting_balance: -1000, ending_balance: 0, amount_paid: 4537 }, 1000],
  ["nothing", { starting_balance: 0, ending_balance: 0, amount_paid: 5537 }, 0], ["a part, by a credit note", { starting_balance: 0, ending_balance: 0, pre_payment_credit_notes_amount: 700, amount_paid: 4837 }, 700],
  ["not known before the invoice is final", { starting_balance: -1000, ending_balance: null, amount_paid: 0 }, 0],
])("a receipt knows what a credit paid: %s", async (_what, amounts, credit) => {
  read.mockResolvedValue({
    id: "in_1", livemode: false, customer: "cus_1", parent: { subscription_details: { subscription: "sub_1" } }, status: "paid", number: "R-1", currency: "usd",
    amount_remaining: 0, total: 5537, subtotal: 4900, total_taxes: [{ amount: 637 }], status_transitions: { paid_at: 1 }, pre_payment_credit_notes_amount: 0,
    lines: { data: [{ pricing: { price_details: { price: "price_1" } }, period: { start: 1, end: 2 } }] }, ...amounts,
  });
  expect(await client.readNoticeInvoice("in_1")).toMatchObject({ amountPaid: amounts.amount_paid, credit, total: 5537, tax: 637 });
});

const rated = (amount: number, tax_type: string, state: string | null = null) => ({ amount, tax_behavior: "exclusive", taxability_reason: "standard_rated", tax_rate_details: { tax_rate: { country: "CA", state, tax_type } } });
const named = { behavior: "exclusive", reason: "standard_rated" };
it("knows the agreed price that ends when the last invoice had a discount and the next has none", async () => {
  const invoice = (off: number) => ({ livemode: false, customer: "cus_1", currency: "usd", subtotal: 9900, total_discount_amounts: off ? [{ amount: off, discount: "di_1" }] : [], total: 9900 - off, amount_due: 9900 - off, total_taxes: [] });
  const ended = async (last: number, next: number) => {
    preview.mockResolvedValue(invoice(next));
    list.mockResolvedValue({ data: [invoice(last)] });
    return (await client.readNextPayment("sub_1")).endedPrice;
  };
  expect([await ended(9800, 0), await ended(9800, 9800), await ended(0, 0)]).toEqual([100, null, null]);
  expect(list).toHaveBeenLastCalledWith({ subscription: "sub_1", limit: 1 });
});

it("reads the next invoice of one subscription, with the place and type of every tax", async () => {
  preview.mockResolvedValue({
    livemode: false, customer: { id: "cus_1" }, parent: { subscription_details: { subscription: "sub_1" } }, currency: "usd",
    subtotal: 4900, total_discount_amounts: [], total: 5488, amount_due: 4988, total_taxes: [rated(245, "gst"), rated(343, "pst", "BC"), { ...rated(0, "sales_tax"), tax_rate_details: { tax_rate: "txr_not_expanded" } }],
  });
  expect(await client.readRenewalPreview("sub_1")).toEqual({
    live: false, customer: "cus_1", subscription: "sub_1", currency: "usd", subtotal: 4900, discount: 0, total: 5488, due: 4988,
    taxes: [{ ...named, amount: 245, tax: "CA/gst" }, { ...named, amount: 343, tax: "CA-BC/pst" }, { ...named, amount: 0, tax: null }],
  });
  expect(preview).toHaveBeenCalledWith({ subscription: "sub_1", expand: ["total_taxes.tax_rate_details.tax_rate"] });
});

it("reads the taxes of the invoice before a given one, and says when there is none", async () => {
  list.mockResolvedValueOnce({ data: [{ total_taxes: [rated(637, "hst")] }] }).mockResolvedValueOnce({ data: [{ total_taxes: null }] }).mockResolvedValueOnce({ data: [] });
  const before = () => client.taxesOfInvoiceBefore("sub_1", "in_2");
  expect([await before(), await before(), await before()]).toEqual([[{ ...named, amount: 637, tax: "CA/hst" }], [], null]);
  expect(list).toHaveBeenCalledWith({ subscription: "sub_1", starting_after: "in_2", limit: 1, expand: ["data.total_taxes.tax_rate_details.tax_rate"] });
});

it("reads the subscriptions of a customer with the reason tax is off", async () => {
  subs.mockResolvedValue({ data: [{
    id: "sub_1", status: "active", customer: "cus_1", livemode: false, cancel_at_period_end: false, cancel_at: null, cancellation_details: null,
    automatic_tax: { enabled: false, disabled_reason: "requires_location_inputs" }, latest_invoice: { id: "in_1" }, metadata: {}, items: { data: [] },
  }] });
  expect(await client.customerSubscriptions("cus_1")).toEqual([expect.objectContaining({
    id: "sub_1", latest_invoice: "in_1", automatic_tax: { enabled: false, disabled_reason: "requires_location_inputs" },
  })]);
  expect(subs).toHaveBeenCalledWith({ customer: "cus_1", limit: 100 });
});

it.each([
  [["address"], true], [["tax_id"], true], [["email"], false], [[], false],
])("the portal that lets an owner change %j: the button shows is %s", async (allowed_updates, shown) => {
  portal.mockResolvedValue({ active: true, livemode: false, features: { customer_update: { enabled: true, allowed_updates } } });
  expect(await client.canEditTaxDetails("bpc_1")).toBe(shown);
});
