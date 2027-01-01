import { matchesBillingMode } from "./billing-mode";
import type {
  BillingEvent,
  BillingStripeClient,
  BillingSubscription,
} from "./billing-client";
import {
  PLANS,
  planPriceOf,
  type PlanKey,
  type SubscriptionEnv,
} from "./plans";

export const SUPPORTED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
]);

const ENTITLED_STATUSES: ReadonlySet<string> = new Set(["active", "trialing"]);

export interface KnownState {
  eventProcessed: boolean;
  subscription: {
    lastEventCreated: number;
  } | null;
  userStudioCreationUnlocked: boolean;
}

export interface EntitlementWrite {
  userId: string;
  plan: PlanKey;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  status: string;
  entitled: boolean;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: number | null;
  lastEventId: string;
  lastEventCreated: number;
}

const USER_ID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isUserId(value: string): boolean {
  return USER_ID_SHAPE.test(value);
}

export type RefusalReason =
  | "event_mode_mismatch"
  | "subscription_mode_mismatch"
  | "no_single_item"
  | "price_not_allowlisted"
  | "currency"
  | "interval"
  | "amount"
  | "quantity"
  | "missing_user_binding"
  | "plan_metadata_mismatch"
  | "user_binding_mismatch"
  | "not_subscription_checkout";

export type WebhookDecision =
  | { kind: "ignored"; reason: "unsupported_event" | "no_subscription" }
  | { kind: "duplicate" }
  | { kind: "stale" }
  | { kind: "refused"; reason: RefusalReason }
  | {
      kind: "apply";
      entitlement: EntitlementWrite;
      unlockStudioCreation: boolean;
    };

export type WebhookOutcome =
  | { http: 200; decision: WebhookDecision }
  | { http: 400; error: "missing_signature" | "invalid_signature" }
  | { http: 502; error: "subscription_unavailable" };

export function subscriptionIdOf(event: BillingEvent): string | null {
  if (event.type.startsWith("customer.subscription.")) return event.object.id;
  return event.object.subscription;
}

export function decideBillingEvent(input: {
  event: BillingEvent;
  subscription: BillingSubscription;
  known: KnownState;
  env: SubscriptionEnv;
}): WebhookDecision {
  const { event, subscription, known, env } = input;

  if (known.eventProcessed) return { kind: "duplicate" };
  if (!matchesBillingMode(env, event.livemode)) return { kind: "refused", reason: "event_mode_mismatch" };
  if (!matchesBillingMode(env, subscription.livemode)) {
    return { kind: "refused", reason: "subscription_mode_mismatch" };
  }
  if (event.type === "checkout.session.completed" && event.object.mode !== "subscription") {
    return { kind: "refused", reason: "not_subscription_checkout" };
  }

  if (subscription.items.length !== 1) {
    return { kind: "refused", reason: "no_single_item" };
  }
  const item = subscription.items[0];
  const sold = planPriceOf(item.price.id, env);
  if (sold === null) {
    return { kind: "refused", reason: "price_not_allowlisted" };
  }
  const planKey = sold.plan;
  const plan = PLANS[planKey];
  if (item.price.currency !== plan.currency) {
    return { kind: "refused", reason: "currency" };
  }
  if (
    item.price.recurring === null ||
    item.price.recurring.interval !== plan.interval ||
    item.price.recurring.interval_count !== 1
  ) {
    return { kind: "refused", reason: "interval" };
  }
  if (item.price.unit_amount !== sold.amount) {
    return { kind: "refused", reason: "amount" };
  }
  if (item.quantity !== 1) return { kind: "refused", reason: "quantity" };

  const userId = subscription.metadata.hone_user_id;
  if (!userId || !isUserId(userId)) {
    return { kind: "refused", reason: "missing_user_binding" };
  }
  const metaPlan = subscription.metadata.hone_plan;
  if (metaPlan !== undefined && metaPlan !== planKey) {
    return { kind: "refused", reason: "plan_metadata_mismatch" };
  }
  if (
    event.type === "checkout.session.completed" &&
    event.object.client_reference_id !== userId
  ) {
    return { kind: "refused", reason: "user_binding_mismatch" };
  }

  if (
    known.subscription !== null &&
    event.created < known.subscription.lastEventCreated
  ) {
    return { kind: "stale" };
  }

  const entitled = ENTITLED_STATUSES.has(subscription.status);
  const alreadyUnlocked = known.userStudioCreationUnlocked;
  return {
    kind: "apply",
    unlockStudioCreation: entitled && !alreadyUnlocked,
    entitlement: {
      userId,
      plan: planKey,
      stripeCustomerId: subscription.customer,
      stripeSubscriptionId: subscription.id,
      status: subscription.status,
      entitled,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      currentPeriodEnd: item.current_period_end,
      lastEventId: event.id,
      lastEventCreated: event.created,
    },
  };
}

export async function handleBillingWebhook(input: {
  rawBody: string;
  signature: string | null;
  client: BillingStripeClient;
  env: SubscriptionEnv;
  lookupEvent: (eventId: string) => Promise<boolean>;
  lookupState: (ids: {
    subscriptionId: string;
    userId: string;
  }) => Promise<Pick<KnownState, "subscription" | "userStudioCreationUnlocked">>;
}): Promise<WebhookOutcome> {
  if (!input.signature) return { http: 400, error: "missing_signature" };

  let event: BillingEvent;
  try {
    event = input.client.constructEvent(input.rawBody, input.signature);
  } catch {
    return { http: 400, error: "invalid_signature" };
  }

  if (!SUPPORTED_EVENT_TYPES.has(event.type)) {
    return { http: 200, decision: { kind: "ignored", reason: "unsupported_event" } };
  }
  if (!matchesBillingMode(input.env, event.livemode)) {
    return { http: 200, decision: { kind: "refused", reason: "event_mode_mismatch" } };
  }
  const subscriptionId = subscriptionIdOf(event);
  if (!subscriptionId) {
    return { http: 200, decision: { kind: "ignored", reason: "no_subscription" } };
  }

  if (await input.lookupEvent(event.id)) {
    return { http: 200, decision: { kind: "duplicate" } };
  }

  let subscription: BillingSubscription;
  try {
    subscription = await input.client.retrieveSubscription(subscriptionId);
  } catch {
    return { http: 502, error: "subscription_unavailable" };
  }
  const rawUserId = subscription.metadata.hone_user_id;
  const userId = rawUserId && isUserId(rawUserId) ? rawUserId : null;
  const state = userId
    ? await input.lookupState({ subscriptionId, userId })
    : { subscription: null, userStudioCreationUnlocked: false };
  const known: KnownState = { eventProcessed: false, ...state };
  return {
    http: 200,
    decision: decideBillingEvent({ event, subscription, known, env: input.env }),
  };
}
