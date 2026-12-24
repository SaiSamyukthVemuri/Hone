import { matchesBillingMode } from "./billing-mode";
import type { BillingEvent, BillingSubscription, createBillingStripeClient } from "./billing-client";
import type { BillingInvoice } from "./invoice-check";
import type { BillingOperatorAlert } from "./paid-studio-alert";
import { planForPriceId, type SubscriptionEnv } from "./plans";
import { isUserId } from "./webhook";

export type TaxNoticeCommand = { p_attempt: string; p_subscription: string; p_kind: "tax_start" | "tax_address"; p_renews_at: string };

export type TaxWatch = {
  client: Pick<
    ReturnType<typeof createBillingStripeClient>,
    "retrieveSubscription" | "customerSubscriptions" | "readInvoice" | "readRenewalPreview" | "taxOfInvoiceBefore" | "turnTaxOn"
  >;
  env: SubscriptionEnv;
  owe: (command: TaxNoticeCommand) => Promise<boolean>;
  startWasSent: (attempt: string, renewsAt: string) => Promise<boolean>;
  report: (alert: BillingOperatorAlert) => Promise<boolean>;
};

const TAX_EVENTS: ReadonlySet<string> = new Set(["customer.updated", "invoice.upcoming", "invoice.finalization_failed"]);
const RENEWING: ReadonlySet<string> = new Set(["active", "trialing", "past_due", "unpaid"]);
const NO_PLACE = "customer_tax_location_invalid";

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
export const taxOf = (invoice: Pick<BillingInvoice, "taxes">) => invoice.taxes.reduce((sum, line) => sum + line.amount, 0);

export const isTaxEvent = (event: BillingEvent) => TAX_EVENTS.has(event.type);

export function attemptOf(sub: BillingSubscription, env: SubscriptionEnv): string | null {
  const { hone_attempt_id: attempt, hone_user_id: user } = sub.metadata;
  return matchesBillingMode(env, sub.livemode) && attempt && isUserId(attempt) && user && isUserId(user) ? attempt : null;
}

export function renewalOf(sub: BillingSubscription, env: SubscriptionEnv): { attempt: string; at: number } | null {
  const attempt = attemptOf(sub, env);
  const at = sub.items[0]?.current_period_end;
  return attempt && at && RENEWING.has(sub.status) && !sub.cancel_at && !sub.cancel_at_period_end ? { attempt, at } : null;
}

async function owe(watch: Pick<TaxWatch, "owe">, sub: BillingSubscription, kind: TaxNoticeCommand["p_kind"], renewal: { attempt: string; at: number }) {
  if (await watch.owe({ p_attempt: renewal.attempt, p_subscription: sub.id, p_kind: kind, p_renews_at: iso(renewal.at) })) return;
  console.error(JSON.stringify({
    event: "billing_tax_notice_unmatched", attempt_id: renewal.attempt, subscription_id: sub.id, kind, timestamp: new Date().toISOString(),
  }));
}

async function report(watch: TaxWatch, alert: BillingOperatorAlert): Promise<void> {
  if (!(await watch.report(alert))) throw new Error("billing_alert_unavailable");
}

// Constraint: Stripe turns tax off by itself and never on again; this never touches access, a payment or a renewal.
export async function keepTaxOn(sub: BillingSubscription, stripeEventId: string, watch: TaxWatch): Promise<boolean> {
  const renewal = renewalOf(sub, watch.env);
  if (!renewal || sub.automatic_tax.enabled) return renewal !== null;
  if ((await watch.client.turnTaxOn(sub.id)) === "on") return true;
  await owe(watch, sub, "tax_address", renewal);
  await report(watch, {
    event: "subscription_tax_address_for_operator", stripeEventId,
    details: { attempt_id: renewal.attempt, subscription_id: sub.id, renews_at: iso(renewal.at) },
  });
  return false;
}

const LEAD_SECONDS = 8 * 86_400;

// Constraint: Stripe announces a renewal 7 days before; a later change of place is looked at at once.
export function renewsSoon(sub: BillingSubscription, env: SubscriptionEnv, now = Date.now()): boolean {
  const renewal = renewalOf(sub, env);
  return renewal !== null && renewal.at - now / 1000 <= LEAD_SECONDS;
}

export async function announceFirstTax(sub: BillingSubscription, watch: Pick<TaxWatch, "client" | "env" | "owe">): Promise<void> {
  const renewal = renewalOf(sub, watch.env);
  if (!renewal) return;
  const last = sub.latest_invoice ? await watch.client.readInvoice(sub.latest_invoice) : null;
  if (last && taxOf(last) > 0) return;
  const next = await watch.client.readRenewalPreview(sub.id);
  if (next.tax > 0) await owe(watch, sub, "tax_start", renewal);
}

async function beforeRenewal(sub: BillingSubscription, stripeEventId: string, watch: TaxWatch): Promise<void> {
  if (await keepTaxOn(sub, stripeEventId, watch)) await announceFirstTax(sub, watch);
}

async function unfinished(event: BillingEvent, watch: TaxWatch): Promise<void> {
  const invoice = event.object.id ? await watch.client.readInvoice(event.object.id) : null;
  if (!invoice?.subscription || invoice.status !== "draft") return;
  const sub = await watch.client.retrieveSubscription(invoice.subscription);
  const attempt = attemptOf(sub, watch.env);
  // Constraint: Hone's Stripe account can bill for other things, so only Hone's own metadata or plan price counts.
  if (!attempt && !planForPriceId(invoice.price ?? "", watch.env)) return;
  const renewal = renewalOf(sub, watch.env);
  const code = invoice.finalizationError ?? "unknown";
  if (renewal && code === NO_PLACE) await owe(watch, sub, "tax_address", renewal);
  await report(watch, {
    event: "subscription_invoice_unfinished_for_operator", stripeEventId: event.id,
    details: { attempt_id: attempt, subscription_id: sub.id, invoice_id: invoice.id, code },
  });
}

export async function acceptTaxEvent(event: BillingEvent, watch: TaxWatch): Promise<void> {
  if (event.type === "invoice.finalization_failed") return unfinished(event, watch);
  if (event.type === "invoice.upcoming") {
    if (event.object.subscription) await beforeRenewal(await watch.client.retrieveSubscription(event.object.subscription), event.id, watch);
    return;
  }
  if (!event.object.id) return;
  for (const sub of await watch.client.customerSubscriptions(event.object.id)) {
    if (renewsSoon(sub, watch.env)) await beforeRenewal(sub, event.id, watch);
    else await keepTaxOn(sub, event.id, watch);
  }
}

export async function checkFirstTaxWasAnnounced(
  invoice: BillingInvoice, attempt: string, stripeEventId: string, watch: TaxWatch,
): Promise<void> {
  if (taxOf(invoice) === 0 || !invoice.subscription || !invoice.periodStart) return;
  if (await watch.startWasSent(attempt, iso(invoice.periodStart))) return;
  if ((await watch.client.taxOfInvoiceBefore(invoice.subscription, invoice.created)) !== 0) return;
  await report(watch, {
    event: "first_tax_without_email_for_operator", stripeEventId,
    details: { attempt_id: attempt, subscription_id: invoice.subscription, invoice_id: invoice.id },
  });
}
