import {
  planForPriceId,
  PLANS,
  type SubscriptionEnv,
} from "./plans";
import { isUserId, decideBillingEvent } from "./webhook";
import type { BillingStripeClient, createBillingStripeClient } from "./billing-client";
import type { BillingOperatorAlert } from "./paid-studio-alert";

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

function scheduledEnd(sub: Awaited<ReturnType<BillingStripeClient["retrieveSubscription"]>>): string | null {
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items[0]?.current_period_end ?? null : null);
  return end === null ? null : new Date(end * 1000).toISOString();
}

function unmatched(event: string, attempt: string, subscription: string): void {
  console.error(JSON.stringify({ event, attempt_id: attempt, subscription_id: subscription, timestamp: new Date().toISOString() }));
}

export type BillingInvoiceHooks = {
  recordCancellation?: (command: { p_subscription: string; p_customer: string; p_attempt: string; p_user: string }) => Promise<boolean>;
  recordSchedule?: (command: ScheduleCommand) => Promise<boolean>;
  reportUnrecognized?: (alert: BillingOperatorAlert) => Promise<boolean>;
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
  const { recordCancellation, recordSchedule, reportUnrecognized } = hooks;
  let event;
  try {
    event = client.constructEvent(raw, signature);
  } catch {
    return 400;
  }
  if (
    event.livemode ||
    (event.account && event.account !== env.HONE_BILLING_ACCOUNT_ID)
  )
    return 200;
  if (event.type === "customer.subscription.deleted" && event.object.id && recordCancellation) {
    const sub = await client.retrieveSubscription(event.object.id);
    const { hone_attempt_id: attempt, hone_user_id: user } = sub.metadata;
    if (sub.id === event.object.id && !sub.livemode && sub.status === "canceled" && isUserId(attempt) && isUserId(user)) {
      const recorded = await recordCancellation({ p_subscription: sub.id, p_customer: sub.customer, p_attempt: attempt, p_user: user });
      if (recorded === false) unmatched("billing_subscription_cancel_unmatched", attempt, sub.id);
    }
    return 200;
  }
  if (event.type === "customer.subscription.updated" && event.object.id && recordSchedule) {
    const sub = await client.retrieveSubscription(event.object.id);
    const { hone_attempt_id: attempt, hone_user_id: user } = sub.metadata;
    if (sub.id === event.object.id && !sub.livemode && sub.status !== "canceled" && isUserId(attempt) && isUserId(user)) {
      const recorded = await recordSchedule({
        p_subscription: sub.id, p_customer: sub.customer, p_attempt: attempt, p_user: user,
        p_cancel_at: scheduledEnd(sub),
        p_event_at: new Date(event.created * 1000).toISOString(),
      });
      if (recorded === false) unmatched("billing_cancel_schedule_unmatched", attempt, sub.id);
    }
    return 200;
  }
  if (event.type !== "invoice.paid" && event.type !== "invoice.payment_failed")
    return 200;
  const invoiceId = event.object.id;
  if (!invoiceId) return 200;
  const invoice = await client.readInvoice(invoiceId);
  if (
    invoice.live ||
    !invoice.subscription ||
    invoice.id !== invoiceId ||
    invoice.subscription !== event.object.subscription
  )
    return 200;
  const subscription = await client.retrieveSubscription(invoice.subscription);
  const attempt = subscription.metadata.hone_attempt_id;
  const plan = planForPriceId(invoice.price ?? "", env);
  if (
    !attempt ||
    !isUserId(attempt) ||
    subscription.id !== invoice.subscription ||
    !invoice.customer ||
    subscription.customer !== invoice.customer
  )
    return 200;
  const unrecognized = !plan ? "unrecognized_price" : invoice.currency !== "usd" ? "unrecognized_currency"
    : invoice.total !== PLANS[plan].unitAmount ? "unrecognized_amount" : null;
  if (unrecognized) {
    // Constraint: collected money Hone cannot apply leaves no row, so the stored alert is its only record.
    if (invoice.status !== "paid" || !(invoice.collected > 0) || !reportUnrecognized ||
        (invoice.reason !== "subscription_create" && invoice.reason !== "subscription_cycle")) return 200;
    const stored = await reportUnrecognized({
      event: "paid_invoice_unrecognized_for_operator",
      stripeEventId: event.id,
      details: { attempt_id: attempt, subscription_id: subscription.id, invoice_id: invoice.id, reason: unrecognized },
    });
    return stored ? 200 : 503;
  }
  if (!plan) return 200;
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
  if (decision.kind !== "apply" || subscription.items[0].price.livemode ||
      (invoice.reason === "subscription_create" && decision.entitlement.plan !== plan))
    return 200;
  const paid =
    invoice.status === "paid" &&
    invoice.amountPaid === invoice.total &&
    invoice.collected === invoice.total;
  let kind: PaidInvoiceCommand["p_kind"];
  if (
    invoice.reason === "subscription_create" &&
    paid &&
    ["active", "past_due", "unpaid", "canceled"].includes(subscription.status)
  )
    kind = "initial_paid";
  else if (invoice.reason === "subscription_cycle" && paid)
    kind = "renewal_paid";
  else if (
    invoice.reason === "subscription_cycle" &&
    (invoice.status === "open" || invoice.status === "uncollectible") &&
    event.type === "invoice.payment_failed"
  )
    kind = "renewal_failed";
  else return 200;
  const restart = subscription.metadata.hone_restart_id;
  if (restart && !isUserId(restart)) return 200;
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
  if (kind === "initial_paid" && (recordSchedule || recordCancellation)) {
    const current = await client.retrieveSubscription(subscription.id);
    if (current.id !== subscription.id || current.livemode) return 200;
    if (current.status === "canceled") {
      if (recordCancellation) {
        const recorded = await recordCancellation({
          p_subscription: current.id, p_customer: invoice.customer, p_attempt: attempt, p_user: decision.entitlement.userId,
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
