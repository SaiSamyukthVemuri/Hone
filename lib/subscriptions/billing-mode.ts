import type { SubscriptionEnv } from "./plans";

export type BillingMode = "test" | "live";

// The one place Hone subscription billing decides test or live: the configured secret key's prefix.
// Anything else, including a restricted key or a missing key, fails closed.
export function billingMode(env: SubscriptionEnv): BillingMode {
  const key = env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
  if (key.startsWith("sk_test_")) return "test";
  if (key.startsWith("sk_live_")) return "live";
  throw new Error("HONE_BILLING_STRIPE_SECRET_KEY must be a Stripe secret key (sk_test_ or sk_live_).");
}

export function isBillingLive(env: SubscriptionEnv): boolean {
  return billingMode(env) === "live";
}

export function matchesBillingMode(env: SubscriptionEnv, livemode: boolean): boolean {
  return livemode === isBillingLive(env);
}
