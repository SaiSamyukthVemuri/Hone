import {
  planForPriceId,
  PLANS,
  resolvePlanPriceId,
  type SubscriptionEnv,
} from "./plans";
import { discountOfCoupon } from "./agreed-price";
import { isUserId, decideBillingEvent } from "./webhook";
import { matchesBillingMode } from "./billing-mode";
import type { BillingStripeClient, createBillingStripeClient } from "./billing-client";
import { checkInvoice, type InvoiceRefusal } from "./invoice-check";
import { invoiceRefusalAlert, taxConcernAlert, type BillingOperatorAlert, type UnappliedInvoiceReason } from "./paid-studio-alert";
import type { RenewalVoidScope } from "./renewal-voids";
import { acceptSubscriptionChange, acceptTaxEvent, checkFirstTaxWasAnnounced, isTaxEvent, keepTaxOn, type TaxWatch } from "./tax-watch";

type Client = ReturnType<typeof createBillingStripeClient>;
export type PaidInvoiceCommand = {
  p_restart?: string;
  p_event: string;
  p_attempt: string;
  p_user: string;
  p_plan: string;
  p_customer: string;
  p_subscription: string;
  p_invoice: string;
  p_kind: "initial_paid" | "renewal_failed" | "renewal_paid";
  p_event_at: string;
};

type ScheduleCommand = {
  p_subscription: string; p_customer: string; p_attempt: string; p_user: string; p_cancel_at: string | null; p_event_at: string;
};

export type CancellationCommand = {
  p_subscription: string; p_customer: string; p_attempt: string; p_user: string; p_reason: string | null;
};

function scheduledEnd(sub: Awaited<ReturnType<BillingStripeClient["retrieveSubscription"]>>): string | null {
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items[0]?.current_period_end ?? null : null);
  return end === null ? null : new Date(end * 1000).toISOString();
}

function unmatched(event: string, attempt: string, subscription: string): void {
  console.error(JSON.stringify({ event, attempt_id: attempt, subscription_id: subscription, timestamp: new Date().toISOString() }));
}

export type BillingInvoiceHooks = {
  recordCancellation?: (command: CancellationCommand) => Promise<boolean>;
  recordSchedule?: (command: ScheduleCommand) => Promise<boolean>;
  reportUnrecognized?: (alert: BillingOperatorAlert) => Promise<boolean>;
  invoiceKnown?: (attempt: string, invoice: string, failed: boolean) => Promise<boolean>;
  reconcileVoids?: (scope: RenewalVoidScope) => Promise<void>;
  tax?: TaxWatch;
};

export async function acceptBillingInvoice(
  raw: string,
  signature: string,
  client: Pick<BillingStripeClient, "constructEvent" | "retrieveSubscription"> &
    Pick<Client, "readInvoice">,
  env: SubscriptionEnv,
  apply: (command: PaidInvoiceCommand) => Promise<string>,
  hooks: BillingInvoiceHooks = {},
): Promise<number> {
  const { recordCancellation, recordSchedule, reportUnrecognized, invoiceKnown, reconcileVoids, tax } = hooks;
  let event;
  try {
    event = client.constructEvent(raw, signature);
  } catch {
    return 400;
  }
  if (event.account && event.account !== env.HONE_BILLING_ACCOUNT_ID) {
    console.error(JSON.stringify({
      event: "billing_webhook_other_account", stripe_event_id: event.id, account_id: event.account, timestamp: new Date().toISOString(),
    }));
    return 200;
  }
  if (!matchesBillingMode(env, event.livemode)) {
    // Constraint: a live event can carry real money, so a test key must leave it with Stripe to retry.
    if (event.livemode) {
      console.error(JSON.stringify({ event: "billing_webhook_live_event_under_test_key", timestamp: new Date().toISOString() }));
      return 503;
    }
    return 200;
  }
  if (event.type === "customer.subscription.deleted" && event.object.id && recordCancellation) {
    const sub = await client.retrieveSubscription(event.object.id);
    const { hone_attempt_id: attempt, hone_user_id: user } = sub.metadata;
    if (sub.id === event.object.id && matchesBillingMode(env, sub.livemode) && sub.status === "canceled" && isUserId(attempt) && isUserId(user)) {
      const recorded = await recordCancellation({
        p_subscription: sub.id, p_customer: sub.customer, p_attempt: attempt, p_user: user, p_reason: sub.cancellation_reason,
      });
      if (recorded === false) unmatched("billing_subscription_cancel_unmatched", attempt, sub.id);
    }
    return 200;
  }
  if (event.type === "customer.subscription.updated" && event.object.id && recordSchedule) {
    const sub = await client.retrieveSubscription(event.object.id);
    const { hone_attempt_id: attempt, hone_user_id: user } = sub.metadata;
    if (sub.id === event.object.id && matchesBillingMode(env, sub.livemode) && sub.status !== "canceled" && isUserId(attempt) && isUserId(user)) {
      const recorded = await recordSchedule({
        p_subscription: sub.id, p_customer: sub.customer, p_attempt: attempt, p_user: user,
        p_cancel_at: scheduledEnd(sub),
        p_event_at: new Date(event.created * 1000).toISOString(),
      });
      if (recorded === false) unmatched("billing_cancel_schedule_unmatched", attempt, sub.id);
    }
    if (tax && sub.id === event.object.id) await acceptSubscriptionChange(sub, event.id, tax);
    return 200;
  }
  if (tax && isTaxEvent(event)) {
    await acceptTaxEvent(event, tax);
    return 200;
  }
  if (event.type !== "invoice.paid" && event.type !== "invoice.payment_failed")
    return 200;
  const invoiceId = event.object.id;
  if (!invoiceId) return 200;
  const invoice = await client.readInvoice(invoiceId);
  if (
    !matchesBillingMode(env, invoice.live) ||
    !invoice.subscription ||
    invoice.id !== invoiceId ||
    invoice.subscription !== event.object.subscription
  )
    return 200;
  const subscription = await client.retrieveSubscription(invoice.subscription);
  const attempt = subscription.metadata.hone_attempt_id;
  const plan = planForPriceId(invoice.price ?? "", env);
  const failedRenewal =
    event.type === "invoice.payment_failed" &&
    invoice.reason === "subscription_cycle" &&
    (invoice.status === "open" || invoice.status === "uncollectible");
  const paidByOwner =
    invoice.status === "paid" && (invoice.reason === "subscription_create" || invoice.reason === "subscription_cycle");
  // Constraint: an invoice Hone does not apply leaves no row, so the stored alert is its only record.
  const refuse = async (reason: InvoiceRefusal | UnappliedInvoiceReason): Promise<number> => {
    if (!reportUnrecognized || !(paidByOwner || failedRenewal)) return 200;
    if (invoiceKnown && attempt && isUserId(attempt) && (await invoiceKnown(attempt, invoice.id, failedRenewal))) return 200;
    const stored = await reportUnrecognized(invoiceRefusalAlert(event.id, reason, failedRenewal, {
      attempt_id: attempt && isUserId(attempt) ? attempt : null, subscription_id: subscription.id, invoice_id: invoice.id,
    }));
    return stored ? 200 : 503;
  };
  if (!attempt || !isUserId(attempt)) return plan ? refuse("subscription_not_recognized") : 200;
  const verdict = checkInvoice(invoice, {
    live: event.livemode,
    subscription: subscription.id,
    customer: subscription.customer,
    terms: plan && { price: resolvePlanPriceId(plan, env) ?? "", currency: PLANS[plan].currency, amount: PLANS[plan].unitAmount, discount: discountOfCoupon(plan, invoice.coupon ?? null) },
  });
  if (!verdict.ok) return refuse(verdict.reason);
  if (!plan || !invoice.customer) return 200;
  const decision = decideBillingEvent({
    event,
    subscription,
    env,
    known: {
      eventProcessed: false,
      subscription: null,
      userStudioCreationUnlocked: false,
    },
  });
  if (decision.kind !== "apply" || !matchesBillingMode(env, subscription.items[0].price.livemode) ||
      (invoice.reason === "subscription_create" && decision.entitlement.plan !== plan))
    return refuse("subscription_not_recognized");
  const paid = verdict.settled;
  let kind: PaidInvoiceCommand["p_kind"];
  if (
    invoice.reason === "subscription_create" &&
    paid &&
    ["active", "past_due", "unpaid", "canceled"].includes(subscription.status)
  )
    kind = "initial_paid";
  else if (invoice.reason === "subscription_cycle" && paid)
    kind = "renewal_paid";
  else if (failedRenewal)
    kind = "renewal_failed";
  else if (invoice.reason === "subscription_create" && paid && subscription.status === "incomplete") return 503;
  else return refuse(paid ? "subscription_status" : "not_fully_collected");
  const restart = subscription.metadata.hone_restart_id;
  if (restart && !isUserId(restart)) return refuse("restart_not_recognized");
  const result = await apply({
    ...(restart ? { p_restart: restart } : {}),
    p_event: event.id,
    p_attempt: attempt,
    p_user: decision.entitlement.userId,
    p_plan: plan,
    p_customer: invoice.customer,
    p_subscription: subscription.id,
    p_invoice: invoice.id,
    p_kind: kind,
    p_event_at: new Date(event.created * 1000).toISOString(),
  });
  if (result === "retry_after_initial") return 503;
  // Constraint: also for a "duplicate" (a retry), and before tax, because this can unlock a paid studio.
  if (reconcileVoids && kind !== "initial_paid" && (result === "recorded" || result === "duplicate")) {
    await reconcileVoids({
      attempt, subscription: subscription.id, customer: invoice.customer, eventId: event.id, live: invoice.live,
    });
  }
  if (verdict.concern && kind !== "renewal_failed" && reportUnrecognized) {
    const noted = await reportUnrecognized(taxConcernAlert(event, verdict.concern, {
      attempt_id: attempt, subscription_id: subscription.id, invoice_id: invoice.id,
    }));
    if (!noted) return 503;
  }
  if (tax && verdict.concern?.kind === "tax_off" && kind !== "renewal_failed") await keepTaxOn(subscription, event.id, tax);
  if (tax && kind === "renewal_paid" && (result === "recorded" || result === "duplicate")) {
    await checkFirstTaxWasAnnounced(invoice, attempt, event.id, tax);
  }
  if (kind === "initial_paid" && (recordSchedule || recordCancellation)) {
    const current = await client.retrieveSubscription(subscription.id);
    if (current.id !== subscription.id || !matchesBillingMode(env, current.livemode)) return 200;
    if (current.status === "canceled") {
      if (recordCancellation) {
        const recorded = await recordCancellation({
          p_subscription: current.id, p_customer: invoice.customer, p_attempt: attempt, p_user: decision.entitlement.userId,
          p_reason: current.cancellation_reason,
        });
        if (!recorded && result === "held") return 503;
      }
    } else if (recordSchedule) {
      await recordSchedule({
        p_subscription: current.id, p_customer: invoice.customer, p_attempt: attempt, p_user: decision.entitlement.userId,
        p_cancel_at: scheduledEnd(current),
        p_event_at: new Date(event.created * 1000).toISOString(),
      });
    }
  }
  return 200;
}
