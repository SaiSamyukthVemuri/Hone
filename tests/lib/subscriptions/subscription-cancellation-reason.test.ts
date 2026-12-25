import { expect, it, vi } from "vitest";

// The real billing client's subscription read carries Stripe's cancellation_details.reason, which tells a Stripe
// cancellation after exhausted payment retries ('payment_failed') from an owner's own ('cancellation_requested').
const retrieve = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    subscriptions = { retrieve };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" } as const;
const stripeSubscription = (cancellation_details: unknown) => ({
  id: "sub_1", status: "canceled", customer: "cus_1", livemode: false, cancel_at_period_end: false, cancel_at: null,
  metadata: {}, items: { data: [] }, automatic_tax: { enabled: false, disabled_reason: null }, cancellation_details,
});

it.each([
  [{ reason: "payment_failed", comment: null, feedback: null }, "payment_failed"],
  [{ reason: "cancellation_requested", comment: null, feedback: null }, "cancellation_requested"],
  [{ reason: null, comment: null, feedback: null }, null],
  [null, null],
  [undefined, null],
])("cancellation_details %j reads as reason %s", async (details, reason) => {
  retrieve.mockResolvedValueOnce(stripeSubscription(details));
  const sub = await createBillingStripeClient(ENV).retrieveSubscription("sub_1");
  expect(sub.cancellation_reason).toBe(reason);
});
