import type Stripe from "stripe";

export const KEY_REFUSED_EVENT = "billing_stripe_key_refused";

const OBJECT_ID = /\/(?:sub|in|cus|price|prod|cs|pi|bpc|taxreg)_[^/]+/g;

// Constraint: Stripe never carries out a request it answers with 401 or 403, so nothing was granted or charged.
export function logKeyRefusal({ status, method, path }: Pick<Stripe.ResponseEvent, "status" | "method" | "path">): void {
  if (status !== 401 && status !== 403) return;
  const endpoint = path.split("?")[0].replace(OBJECT_ID, "/{id}");
  console.error(JSON.stringify({ event: KEY_REFUSED_EVENT, status, method, endpoint, timestamp: new Date().toISOString() }));
}
