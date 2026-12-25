import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import type { InvoiceRow } from "@/lib/subscriptions/billing-overview";
import { billingKeySet } from "@/lib/subscriptions/tax-admin";
import type { StudioSubscription } from "./console-reads";

type StripeAnswer<T> = { live: boolean; answer: T | null };

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);

async function ask<T>(read: string, run: (stripe: ReturnType<typeof createBillingStripeClient>) => Promise<T>): Promise<StripeAnswer<T> | null> {
  await requirePlatformAdmin();
  if (!billingKeySet()) return null;
  const live = isBillingLive(process.env);
  try {
    return { live, answer: await run(createBillingStripeClient(process.env)) };
  } catch (error) {
    console.error(JSON.stringify({ event: "admin_stripe_read_failed", read, ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return { live, answer: null };
  }
}

export type StripeBilling = { renewsAt: string | null; hasCard: boolean; invoices: InvoiceRow[] };
export const readStripeBilling = (of: Pick<StudioSubscription, "customer" | "subscription">) => ask("studio_billing", async (stripe): Promise<StripeBilling> => {
  const [profile, invoices] = await Promise.all([stripe.billingProfile(of.customer, of.subscription), stripe.billingInvoices(of.customer, of.subscription)]);
  return { renewsAt: iso(profile.renews), hasCard: profile.hasMethod, invoices: invoices.rows };
});
