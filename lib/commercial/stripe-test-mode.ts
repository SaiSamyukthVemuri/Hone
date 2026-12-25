import { isBillingLive } from "@/lib/subscriptions/billing-mode";

// Security: a running subscription is paused or repriced in Stripe test mode only. No key means no.
export function changesSubscriptions(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  try {
    return !isBillingLive(env);
  } catch {
    return false;
  }
}
