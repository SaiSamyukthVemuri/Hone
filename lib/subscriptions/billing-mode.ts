import type { SubscriptionEnv } from "./plans";

export type BillingMode = "test" | "live";

const MODE_OF_KEY = /^(?:sk|rk)_(test|live)_/;

// Security: only the key prefix decides test or live; any other or missing key fails closed.
export function billingMode(env: SubscriptionEnv): BillingMode {
  const found = MODE_OF_KEY.exec(env.HONE_BILLING_STRIPE_SECRET_KEY ?? "");
  if (!found) throw new Error("HONE_BILLING_STRIPE_SECRET_KEY must be a Stripe server key (sk_test_, sk_live_, rk_test_ or rk_live_).");
  return found[1] as BillingMode;
}

export function isBillingLive(env: SubscriptionEnv): boolean {
  return billingMode(env) === "live";
}

export function matchesBillingMode(env: SubscriptionEnv, livemode: boolean): boolean {
  return livemode === isBillingLive(env);
}
