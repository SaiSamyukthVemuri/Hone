import { matchesBillingMode } from "./billing-mode";
import type { BillingEvent, BillingSubscription, createBillingStripeClient } from "./billing-client";
import type { BillingInvoice } from "./invoice-check";
import { chargedTaxes } from "./invoice-taxes";
import type { BillingOperatorAlert } from "./paid-studio-alert";
import { planForPriceId, type SubscriptionEnv } from "./plans";
import { isUserId } from "./webhook";

type Renewal = { p_attempt: string; p_subscription: string; p_renews_at: string };
export type TaxStartCommand = Renewal & { p_taxes: string[] };
export type TaxAddressCommand = Renewal & { p_kind: "tax_address" };

export type TaxWatch = {
  client: Pick<
    ReturnType<typeof createBillingStripeClient>,
    "retrieveSubscription" | "customerSubscriptions" | "readInvoice" | "readRenewalPreview" | "taxesOfInvoiceBefore" | "turnTaxOn"
  >;
  env: SubscriptionEnv;
  oweStart: (command: TaxStartCommand) => Promise<boolean>;
  oweAddress: (command: TaxAddressCommand) => Promise<boolean>;
  oweRenewal: (command: Renewal) => Promise<boolean>;
  taxesAnnounced: (attempt: string, renewsAt: string) => Promise<string[]>;
  report: (alert: BillingOperatorAlert) => Promise<boolean>;
};

const TAX_EVENTS: ReadonlySet<string> = new Set(["customer.updated", "invoice.upcoming", "invoice.finalization_failed"]);
const RENEWING: ReadonlySet<string> = new Set(["active", "trialing", "past_due", "unpaid"]);
const NO_PLACE = "customer_tax_location_invalid";

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const newTaxes = (charged: string[], before: string[]) => charged.filter((tax) => !before.includes(tax));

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

async function owe(sub: BillingSubscription, kind: "tax_start" | "tax_address" | "renewal", renewal: { attempt: string; at: number }, save: (renewal: Renewal) => Promise<boolean>) {
  if (await save({ p_attempt: renewal.attempt, p_subscription: sub.id, p_renews_at: iso(renewal.at) })) return;
  console.error(JSON.stringify({
    event: "billing_tax_notice_unmatched", attempt_id: renewal.attempt, subscription_id: sub.id, kind, timestamp: new Date().toISOString(),
  }));
}

const oweAddress = (sub: BillingSubscription, renewal: { attempt: string; at: number }, watch: TaxWatch) =>
  owe(sub, "tax_address", renewal, (at) => watch.oweAddress({ ...at, p_kind: "tax_address" }));

async function report(watch: TaxWatch, alert: BillingOperatorAlert): Promise<void> {
  if (!(await watch.report(alert))) throw new Error("billing_alert_unavailable");
}

// Constraint: Stripe turns tax off by itself and never on again; this never touches access, a payment or a renewal.
export async function keepTaxOn(sub: BillingSubscription, stripeEventId: string, watch: TaxWatch): Promise<boolean> {
  const renewal = renewalOf(sub, watch.env);
  if (!renewal || sub.automatic_tax.enabled) return renewal !== null;
  if ((await watch.client.turnTaxOn(sub.id)) === "on") return true;
  await oweAddress(sub, renewal, watch);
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

export async function announceFirstTax(sub: BillingSubscription, watch: Pick<TaxWatch, "client" | "env" | "oweStart">): Promise<boolean> {
  const renewal = renewalOf(sub, watch.env);
  if (!renewal) return false;
  const last = sub.latest_invoice ? await watch.client.readInvoice(sub.latest_invoice) : null;
  const next = await watch.client.readRenewalPreview(sub.id);
  const added = newTaxes(chargedTaxes(next.taxes), chargedTaxes(last?.taxes ?? []));
  if (added.length > 0) await owe(sub, "tax_start", renewal, (at) => watch.oweStart({ ...at, p_taxes: added }));
  return added.length > 0;
}

async function beforeRenewal(sub: BillingSubscription, stripeEventId: string, watch: TaxWatch): Promise<void> {
  // Constraint: the email about a new tax also says when and how much is charged, so the owner gets one of the two.
  if ((await keepTaxOn(sub, stripeEventId, watch)) && (await announceFirstTax(sub, watch))) return;
  const renewal = sub.status === "unpaid" || sub.paused ? null : renewalOf(sub, watch.env);
  if (renewal) await owe(sub, "renewal", renewal, watch.oweRenewal);
}

// Constraint: call this after the end of the subscription is saved, because no tax email is due while one is set.
export async function acceptSubscriptionChange(sub: BillingSubscription, stripeEventId: string, watch: TaxWatch): Promise<void> {
  if (renewsSoon(sub, watch.env)) await beforeRenewal(sub, stripeEventId, watch);
  else if (sub.automatic_tax.disabled_reason) await keepTaxOn(sub, stripeEventId, watch);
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
  if (renewal && code === NO_PLACE) await oweAddress(sub, renewal, watch);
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
  const charged = chargedTaxes(invoice.taxes);
  if (charged.length === 0 || !invoice.subscription || !invoice.periodStart) return;
  const before = await watch.client.taxesOfInvoiceBefore(invoice.subscription, invoice.id);
  const added = before ? newTaxes(charged, chargedTaxes(before)) : [];
  if (added.length === 0) return;
  const untold = newTaxes(added, await watch.taxesAnnounced(attempt, iso(invoice.periodStart)));
  if (untold.length === 0) return;
  await report(watch, {
    event: "first_tax_without_email_for_operator", stripeEventId,
    details: { attempt_id: attempt, subscription_id: invoice.subscription, invoice_id: invoice.id, taxes: untold.join(", ") },
  });
}
