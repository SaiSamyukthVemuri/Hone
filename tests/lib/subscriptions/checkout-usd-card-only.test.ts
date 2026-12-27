import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Sam's decision: paid studio subscriptions are USD only and card only. It is enforced PER SESSION in code, not in the Stripe
// dashboard, because the billing account also serves studio treatment payments and a dashboard-level Adaptive Pricing or payment
// method change would reach them. These tests drive the real client and pin the exact Checkout Session create call.
const create = vi.fn();
const retrieve = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    prices = { retrieve };
    checkout = { sessions: { create } };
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

beforeEach(() => {
  create.mockReset();
  retrieve.mockReset();
  create.mockResolvedValue({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  retrieve.mockImplementation(async (id: string) => ({
    id,
    active: true,
    currency: "usd",
    type: "recurring",
    livemode: false,
    unit_amount: id === STUDIO ? PLANS.studio.unitAmount : PLANS.solo.unitAmount,
    recurring: { interval: "month", interval_count: 1 },
    tax_behavior: "exclusive", product: { tax_code: "txcd_10103001" },
  }));
});

describe("subscription Checkout is USD only and card only, per session", () => {
  for (const plan of ["solo", "studio"] as const) {
    it(`${plan}: the create call carries card-only methods, Adaptive Pricing off, Link off and tax on`, async () => {
      const result = await createSubscriptionCheckout({
        client: createBillingStripeClient(ENV),
        env: ENV,
        plan,
        origin: "https://app.example.test",
        user: { id: "user-1", email: "owner@example.test" },
        attemptId: "00000000-0000-4000-8000-000000000001",
        generation: 1,
        nowSeconds: 1_800_000_000,
      });
      expect(result.ok).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
      const [params] = create.mock.calls[0];
      expect(params.payment_method_types).toEqual(["card"]);
      expect(params.adaptive_pricing).toEqual({ enabled: false });
      expect(params.automatic_tax).toEqual({ enabled: true });
      // payment_method_types ["card"] still lets Checkout surface Link, including its bank-payment row. Link is turned off per session.
      expect(params.wallet_options).toEqual({ link: { display: "never" } });
      expect(params.mode).toBe("subscription");
      expect(params.line_items).toEqual([{ price: plan === "studio" ? STUDIO : SOLO, quantity: 1 }]);
      // A fixed-USD price is not overridden by a currency parameter.
      expect(params).not.toHaveProperty("currency");
    });
  }

  it("the create call carries these keys and no other", async () => {
    await createSubscriptionCheckout({
      client: createBillingStripeClient(ENV), env: ENV, plan: "solo", origin: "https://app.example.test",
      user: { id: "user-1", email: "owner@example.test" }, attemptId: "00000000-0000-4000-8000-000000000001", generation: 1, nowSeconds: 1_800_000_000,
    });
    expect(Object.keys(create.mock.calls[0][0]).sort()).toEqual([
      "adaptive_pricing", "automatic_tax", "billing_address_collection", "cancel_url", "client_reference_id", "customer_email", "expires_at",
      "line_items", "metadata", "mode", "payment_method_types", "subscription_data", "success_url", "tax_id_collection", "wallet_options",
    ]);
  });
});

describe("treatment-payment Stripe code is untouched", () => {
  it("no treatment-payment module mentions Adaptive Pricing, and only the billing client creates a Checkout Session", () => {
    for (const file of ["lib/billing/session-payment-charge.ts", "lib/stripe/setup-intent.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/adaptive_pricing/);
    }
    expect(readFileSync("lib/billing/session-payment-charge.ts", "utf8")).toMatch(/paymentIntents\.create\(/);
    expect(readFileSync("lib/billing/session-payment-charge.ts", "utf8")).not.toMatch(/checkout\.sessions\.create/);
    expect(readFileSync("lib/subscriptions/billing-client.ts", "utf8").match(/checkout\.sessions\.create\(/g)).toHaveLength(1);
  });
});
