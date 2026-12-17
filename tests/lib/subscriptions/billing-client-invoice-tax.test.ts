import { describe, expect, it, vi } from "vitest";

// HON-89: with HONE_BILLING_AUTOMATIC_TAX on, the first-invoice check subtracts the invoice's own tax, so the real client must
// read that tax from Stripe's total_taxes rather than leave it at zero.
const retrieve = vi.fn();
const retrieveSubscription = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    invoices = { retrieve };
    subscriptions = { retrieve: retrieveSubscription };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const invoice = (totalTaxes: { amount: number }[] | null) => ({
  id: "in_1", livemode: false, customer: "cus_1", billing_reason: "subscription_create", status: "paid", currency: "usd",
  total: 4900 + (totalTaxes ?? []).reduce((s, t) => s + t.amount, 0), amount_paid: 0, total_taxes: totalTaxes,
  parent: { subscription_details: { subscription: "sub_1" } },
  lines: { data: [], has_more: false }, payments: { data: [] },
});

describe("readInvoice reports the invoice's tax", () => {
  const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit" });

  it("sums every tax amount Stripe lists", async () => {
    retrieve.mockResolvedValue(invoice([{ amount: 245 }, { amount: 392 }]));
    expect(await client.readInvoice("in_1")).toMatchObject({ total: 5537, tax: 637 });
  });

  it("is zero when Stripe lists no tax", async () => {
    for (const taxes of [[], null]) {
      retrieve.mockResolvedValue(invoice(taxes));
      expect((await client.readInvoice("in_1")).tax).toBe(0);
    }
  });
});

// HON-89: the invoice check reads the subscription's own automatic tax, which Stripe keeps for the subscription's life, so a
// change to HONE_BILLING_AUTOMATIC_TAX never changes how an existing subscription's invoices are judged.
describe("retrieveSubscription reports the subscription's own automatic tax", () => {
  const sub = (automaticTax: unknown) => ({
    id: "sub_1", status: "active", customer: "cus_1", livemode: false, cancel_at_period_end: false, cancel_at: null,
    metadata: {}, items: { data: [] }, automatic_tax: automaticTax,
  });

  it.each([
    [{ enabled: true }, true],
    [{ enabled: false }, false],
    [undefined, false],
    [null, false],
  ])("Stripe's %j reads as %s, whatever the setting", async (automaticTax, enabled) => {
    for (const setting of [undefined, "true"]) {
      retrieveSubscription.mockResolvedValue(sub(automaticTax));
      const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_AUTOMATIC_TAX: setting });
      expect((await client.retrieveSubscription("sub_1")).automatic_tax).toEqual({ enabled });
    }
  });
});
