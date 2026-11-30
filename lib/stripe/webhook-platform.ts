import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type Stripe from "stripe";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { PLATFORM_ENV, type StripePlatform } from "@/lib/stripe/platform-routing";
import { getStripe, getStripeFor } from "@/lib/stripe/server";

// HON-90. WHICH PLATFORM A WEBHOOK DELIVERY BELONGS TO.
//
// Each platform account signs its own events with its own endpoint secret, so each has its OWN route (the CA one is the existing
// /api/stripe/webhook, unchanged; the US one is /api/stripe/webhook-us). The platform is therefore the ROUTE the delivery arrived on,
// fixed in code by which route file runs -- never read from the request body, a header or a query. The US route runs the shared handler
// inside runWithWebhookPlatform("US"); a delivery with no context is the CA platform, exactly as before.

const store = new AsyncLocalStorage<StripePlatform>();

export function runWithWebhookPlatform<T>(platform: StripePlatform, fn: () => Promise<T>): Promise<T> {
  return store.run(platform, fn);
}

export function currentWebhookPlatform(): StripePlatform {
  return store.getStore() ?? "CA";
}

/** The signing secret of the platform this delivery arrived on. Only that platform's own variable is read. */
export function webhookSecretVariable(): string {
  return PLATFORM_ENV[currentWebhookPlatform()].webhookSecret;
}

/** The Stripe client of the platform this delivery arrived on (CA: the existing getStripe()). */
export function webhookStripe(): Stripe {
  if (currentWebhookPlatform() === "US") {
    const stripe = getStripeFor("US");
    return stripe;
  }
  const stripe = getStripe();
  return stripe;
}

/**
 * On the US route only: whether the connected account the event names is owned by the US platform. It decides from the ROUTE'S OWN ROW,
 * the (account id, event mode) settings row that already found the studio, so it can never disagree with that row and never reads the other
 * mode's row. `recordedPlatform` is that row's stripe_platform (0402).
 *   "ok"          not the US route, or the row records US, or it records nothing and the studio's verified jurisdiction says US
 *   "mismatch"    the row records CA, or records nothing and the studio is not a US studio: treated as an unbound account
 *   "read_failed" the jurisdiction read failed. NOT a mismatch: the caller answers retryably (5xx) before claiming, so Stripe redelivers.
 * The CA route does no such check: its behaviour is unchanged.
 */
export async function usWebhookStudioPlatform(studioId: string, recordedPlatform: unknown): Promise<"ok" | "mismatch" | "read_failed"> {
  if (currentWebhookPlatform() !== "US") return "ok";
  if (recordedPlatform === "US") return "ok";
  if (recordedPlatform === "CA") return "mismatch";
  if (recordedPlatform != null) return "mismatch"; // outside CA/US: never guessed
  const read = await getStudioPaymentJurisdiction(studioId);
  if (read.ok) return read.jurisdiction.country === "US" ? "ok" : "mismatch";
  return read.reason === "read_failed" ? "read_failed" : "mismatch";
}
