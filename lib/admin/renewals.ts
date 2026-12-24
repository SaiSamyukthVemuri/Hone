import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import type { InvoiceRow } from "@/lib/subscriptions/billing-overview";
import { billingKeySet } from "@/lib/subscriptions/tax-admin";
import type { StudioSubscription } from "./console-reads";

const SUBSCRIPTIONS_READ = 1000;

export type Renewal = { renewsAt: string | null; monthlyCents: number | null; currency: string };
export type Renewals = { of: Map<string, Renewal>; more: boolean };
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

// Constraint: null means Hone has no Stripe key here; an answer of null means Stripe did not answer. Neither is a zero.
export const readRenewals = () => ask("renewals", async (stripe): Promise<Renewals> => {
  const { list, more } = await stripe.subscribers(SUBSCRIPTIONS_READ);
  return {
    more,
    of: new Map(list.map(({ subscription: sub }) => {
      const monthly = sub.items.every((item) => item.price.unit_amount !== null && item.price.recurring?.interval === "month" && item.price.recurring.interval_count === 1);
      return [sub.id, {
        renewsAt: sub.cancel_at || sub.cancel_at_period_end ? null : iso(sub.items[0]?.current_period_end),
        monthlyCents: monthly && sub.items.length > 0 ? sub.items.reduce((sum, item) => sum + item.price.unit_amount! * (item.quantity ?? 1), 0) : null,
        currency: sub.items[0]?.price.currency ?? "usd",
      }];
    })),
  };
});

export type StripeBilling = { renewsAt: string | null; hasCard: boolean; invoices: InvoiceRow[] };
export const readStripeBilling = (of: Pick<StudioSubscription, "customer" | "subscription">) => ask("studio_billing", async (stripe): Promise<StripeBilling> => {
  const [profile, invoices] = await Promise.all([stripe.billingProfile(of.customer, of.subscription), stripe.billingInvoices(of.customer, of.subscription)]);
  return { renewsAt: iso(profile.renews), hasCard: profile.hasMethod, invoices: invoices.rows };
});

/** What the running subscriptions cost in one month by their prices in Stripe. Null when one of them could not be read. */
export function monthlyTotal(subscriptions: readonly StudioSubscription[], renewals: Renewals | null): number | null {
  if (!renewals) return null;
  let total = 0;
  for (const sub of subscriptions) {
    if (sub.status === "canceled" || sub.status === "paused") continue;
    const renewal = renewals.of.get(sub.subscription);
    if (!renewal || renewal.monthlyCents === null || renewal.currency !== "usd") return null;
    total += renewal.monthlyCents;
  }
  return total;
}

export const stripePage = (live: boolean, kind: "customers" | "subscriptions" | "invoices", id: string) => `https://dashboard.stripe.com/${live ? "" : "test/"}${kind}/${id}`;
