// A FAKE billing-Stripe client. It never touches the network or the SDK, so a
// test using it cannot reach Stripe even by mistake.

import type {
  BillingCoupon,
  BillingEvent,
  BillingPrice,
  BillingStripeClient,
  BillingSubscription,
  CreateCheckoutSessionParams,
} from "@/lib/subscriptions/billing-client";
import type { BillingInvoice } from "@/lib/subscriptions/invoice-check";
import type { SubscriptionEnv } from "@/lib/subscriptions/plans";

export const SOLO_PRICE = "price_testSolo123";
export const STUDIO_PRICE = "price_testStudio123";

export const ENV_ON: SubscriptionEnv = {
  HONE_TURNSTILE_SITE_KEY: "0x4AAAAAAAfixturefixture01",
  HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture",
  HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
  HONE_SELF_SERVE_CHECKOUT_ENABLED: "true",
  HONE_STRIPE_PRICE_SOLO: SOLO_PRICE,
  HONE_STRIPE_PRICE_STUDIO: STUDIO_PRICE,
};

export function price(over: Partial<BillingPrice> = {}): BillingPrice {
  return {
    id: SOLO_PRICE,
    active: true,
    currency: "usd",
    unit_amount: 4900,
    type: "recurring",
    livemode: false,
    recurring: { interval: "month", interval_count: 1 },
    currency_options: ["usd"],
    tax_behavior: "exclusive",
    product_tax_code: "txcd_10103001",
    ...over,
  };
}

/** What Stripe puts on an invoice with one price, no discount and no credit, in a place without sales tax. */
export function untaxed(subtotal = 4900) {
  return {
    subtotal, discount: 0, taxes: [{ amount: 0, behavior: "exclusive", reason: "not_subject_to_tax", tax: "US-OR/tax" }] as BillingInvoice["taxes"],
    total: subtotal,
    automaticTax: { enabled: true, status: "complete" } as BillingInvoice["automaticTax"],
    place: { country: "US", state: "OR" } as BillingInvoice["place"],
    creditUsed: 0, creditNotes: 0, amountPaid: subtotal, collected: subtotal,
  };
}

/** The same invoice after automatic tax was switched off for the subscription. */
export function taxOff(subtotal = 4900) {
  return { ...untaxed(subtotal), taxes: [], automaticTax: { enabled: false, status: null } };
}

/** The same invoice with tax on top: one exclusive tax line per amount, paid in full. One amount is Ontario's, two are British Columbia's. */
export function taxed(subtotal: number, amounts: number[], reason = "standard_rated", taxes = amounts.length > 1 ? ["CA/gst", "CA-BC/pst"] : ["CA/hst"]) {
  const total = subtotal + amounts.reduce((sum, part) => sum + part, 0);
  return {
    ...untaxed(subtotal), total, amountPaid: total, collected: total,
    taxes: amounts.map((amount, i) => ({ amount, behavior: "exclusive", reason, tax: taxes[i] })),
    place: { country: "CA", state: "ON" },
  };
}

export function subscription(
  over: Partial<BillingSubscription> = {},
  itemPrice: Partial<BillingSubscription["items"][number]["price"]> = {},
  item: Partial<BillingSubscription["items"][number]> = {},
): BillingSubscription {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    livemode: false,
    cancel_at_period_end: false,
    cancel_at: null,
    cancellation_reason: null,
    automatic_tax: { enabled: true, disabled_reason: null },
    latest_invoice: "in_last",
    metadata: { hone_user_id: "11111111-1111-4111-8111-111111111111", hone_plan: "solo" },
    items: [
      {
        price: {
          id: SOLO_PRICE,
          currency: "usd",
          unit_amount: 4900,
          livemode: false,
          recurring: { interval: "month", interval_count: 1 },
          ...itemPrice,
        },
        quantity: 1,
        current_period_end: 2_000_000_000,
        ...item,
      },
    ],
    ...over,
  };
}

export function event(over: Partial<BillingEvent> = {}): BillingEvent {
  return {
    id: "evt_1",
    type: "customer.subscription.updated",
    created: 1000,
    livemode: false,
    object: {
      id: "sub_1",
      mode: null,
      client_reference_id: null,
      subscription: null,
      metadata: {},
    },
    ...over,
  };
}

export interface FakeBilling extends BillingStripeClient {
  calls: {
    retrievePrice: string[];
    retrieveSubscription: string[];
    createCheckoutSession: CreateCheckoutSessionParams[];
    constructEvent: number;
    closeCheckout: string[];
  };
}

export function fakeBilling(opts: {
  prices?: Record<string, BillingPrice>;
  subscription?: BillingSubscription | Error;
  /** The only (rawBody, signature) pair the fake accepts, with its event. */
  signed?: { rawBody: string; signature: string; event: BillingEvent };
  checkoutUrl?: string | null;
  /** When set, createCheckoutSession throws this. */
  createError?: Error;
  coupon?: BillingCoupon;
  /** What a lookup of the attempt's earlier Stripe session returns (default: none). */
  prior?: { id: string; status: string; url: string | null; expires_at: number; metadata?: Record<string, string> } | null;
} = {}): FakeBilling {
  const calls: FakeBilling["calls"] = {
    retrievePrice: [],
    retrieveSubscription: [],
    createCheckoutSession: [],
    constructEvent: 0,
    closeCheckout: [],
  };
  const fake: BillingStripeClient & { calls: FakeBilling["calls"] } = {
    calls,
    async retrievePrice(id) {
      calls.retrievePrice.push(id);
      const p = opts.prices?.[id];
      if (!p) throw new Error("no such price");
      return p;
    },
    async retrieveCoupon(id) {
      if (opts.coupon?.id !== id) throw new Error("no such coupon");
      return opts.coupon;
    },
    async retrieveSubscription(id) {
      calls.retrieveSubscription.push(id);
      const s = opts.subscription;
      if (!s || s instanceof Error) throw s ?? new Error("no such subscription");
      return s;
    },
    async createCheckoutSession(params) {
      calls.createCheckoutSession.push(params);
      if (opts.createError) throw opts.createError;
      return {
        id: "cs_test_1",
        url:
          opts.checkoutUrl === undefined
            ? "https://checkout.stripe.test/c/cs_test_1"
            : opts.checkoutUrl,
      };
    },
    constructEvent(rawBody, signature) {
      calls.constructEvent += 1;
      const s = opts.signed;
      if (!s || s.rawBody !== rawBody || s.signature !== signature) {
        throw new Error("signature mismatch");
      }
      return s.event;
    },
  };
  // The real client also looks up an attempt's earlier Checkout session; the interface type predates it.
  return Object.assign(fake, {
    async findAttemptSession() {
      return (opts.prior ?? null) as never;
    },
    async closeCheckout(id: string) {
      calls.closeCheckout.push(id);
    },
  }) as FakeBilling;
}
