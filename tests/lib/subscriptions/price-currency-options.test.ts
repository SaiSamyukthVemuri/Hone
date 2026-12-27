import { beforeEach, describe, expect, it, vi } from "vitest";

// G11: Checkout has adaptive pricing off, but a Price that carries currency_options can still be offered in those other
// currencies. Hone bills Solo and Studio in USD only, so a price whose expanded currency_options name any currency other than
// its own is refused, at checkout and at a tier change. The default price read hides currency_options, so the client must
// expand them.
const create = vi.fn();
const retrieve = vi.fn();
const subRetrieve = vi.fn();
const subUpdate = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    prices = { retrieve };
    checkout = { sessions: { create } };
    subscriptions = { retrieve: subRetrieve, update: subUpdate };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";
import { PLANS } from "@/lib/subscriptions/plans";

const SOLO = "price_1SoloSoloSoloSolo";
const STUDIO = "price_1StudioStudioStudio";
const ENV = {
  HONE_SELF_SERVE_CHECKOUT_ENABLED: "true",
  HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit",
  HONE_BILLING_WEBHOOK_SECRET: "whsec_unit",
  HONE_STRIPE_PRICE_SOLO: SOLO,
  HONE_STRIPE_PRICE_STUDIO: STUDIO,
} as const;

function stripePrice(id: string, currencyOptions?: Record<string, object>) {
  return {
    id,
    active: true,
    currency: "usd",
    type: "recurring",
    livemode: false,
    unit_amount: id === STUDIO ? PLANS.studio.unitAmount : PLANS.solo.unitAmount,
    recurring: { interval: "month", interval_count: 1 },
    tax_behavior: "exclusive", product: { tax_code: "txcd_10103001" },
    ...(currencyOptions ? { currency_options: currencyOptions } : {}),
  };
}

function checkout() {
  return createSubscriptionCheckout({
    client: createBillingStripeClient(ENV),
    env: ENV,
    plan: "solo",
    origin: "https://app.example.test",
    user: { id: "user-1", email: "owner@example.test" },
    attemptId: "00000000-0000-4000-8000-000000000001",
    generation: 1,
    nowSeconds: 1_800_000_000,
  });
}

const CHANGE = {
  id: "00000000-0000-4000-8000-0000000000c1",
  plan: "solo" as const,
  target: "studio" as const,
  user: "user-1",
  attempt: "00000000-0000-4000-8000-000000000001",
  subscription: "sub_1",
  customer: "cus_1",
};

function soloSubscription() {
  return {
    id: "sub_1",
    livemode: false,
    customer: "cus_1",
    status: "active",
    cancel_at: null,
    cancel_at_period_end: false,
    pending_update: null,
    schedule: null,
    metadata: { hone_attempt_id: CHANGE.attempt, hone_user_id: CHANGE.user, hone_plan: "solo" },
    items: { has_more: false, data: [{ id: "si_1", quantity: 1, price: { id: SOLO, livemode: false } }] },
  };
}

beforeEach(() => {
  for (const f of [create, retrieve, subRetrieve, subUpdate]) f.mockReset();
  create.mockResolvedValue({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  subRetrieve.mockResolvedValue(soloSubscription());
  subUpdate.mockImplementation(async () => ({
    ...soloSubscription(),
    metadata: { ...soloSubscription().metadata, hone_plan: "studio" },
    items: { has_more: false, data: [{ id: "si_1", quantity: 1, price: { id: STUDIO, livemode: false } }] },
  }));
});

describe("checkout reads the price with its currency_options", () => {
  it("expands currency_options on the price read", async () => {
    retrieve.mockImplementation(async (id: string) => stripePrice(id, { usd: {} }));
    const result = await checkout();
    expect(result.ok).toBe(true);
    expect(retrieve).toHaveBeenCalledWith(SOLO, { expand: ["currency_options", "product"] });
  });

  it("refuses a price that can also be charged in another currency, and creates no session", async () => {
    retrieve.mockImplementation(async (id: string) => stripePrice(id, { usd: {}, cad: {} }));
    expect(await checkout()).toEqual({ ok: false, reason: "price_currency_options" });
    expect(create).not.toHaveBeenCalled();
  });

  it("accepts a price whose only currency option is its own, or that has none", async () => {
    retrieve.mockImplementation(async (id: string) => stripePrice(id, { usd: {} }));
    expect((await checkout()).ok).toBe(true);
    retrieve.mockImplementation(async (id: string) => stripePrice(id));
    expect((await checkout()).ok).toBe(true);
  });
});

describe("a tier change reads the target price with its currency_options", () => {
  it("refuses a target price offered in another currency, and updates nothing", async () => {
    retrieve.mockImplementation(async (id: string) => stripePrice(id, { usd: {}, eur: {} }));
    await expect(createBillingStripeClient(ENV).applyOwnerChange(CHANGE)).rejects.toThrow("Unexpected tier price");
    expect(retrieve).toHaveBeenCalledWith(STUDIO, { expand: ["currency_options", "product"] });
    expect(subUpdate).not.toHaveBeenCalled();
  });

  it("applies the change for a USD-only target price", async () => {
    retrieve.mockImplementation(async (id: string) => stripePrice(id, { usd: {} }));
    await expect(createBillingStripeClient(ENV).applyOwnerChange(CHANGE)).resolves.toBe("applied");
    expect(subUpdate).toHaveBeenCalledTimes(1);
  });
});
