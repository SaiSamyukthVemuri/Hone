import Stripe from "stripe";
import type { CancelChange, TierChange } from "./subscription-change";
import { parsePlanKey, PLANS, resolvePlanPriceId } from "./plans";
import { priceRefusal } from "./checkout-session";
import { readBillingInvoices, readBillingProfile, readPaymentRecovery } from "./billing-overview";
import { isBillingLive } from "./billing-mode";

export interface BillingPrice {
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number | null;
  type: string;
  livemode: boolean;
  recurring: { interval: string; interval_count: number } | null;
  currency_options: string[];
}

// Constraint: Stripe's default price read hides currency_options, so every billing price read expands them.
const PRICE_READ = { expand: ["currency_options"] };

function billingPrice(p: Stripe.Price): BillingPrice {
  return {
    id: p.id,
    active: p.active,
    currency: p.currency,
    unit_amount: p.unit_amount,
    type: p.type,
    livemode: p.livemode,
    recurring: p.recurring ? { interval: p.recurring.interval, interval_count: p.recurring.interval_count } : null,
    currency_options: Object.keys(p.currency_options ?? {}),
  };
}

export interface BillingSubscriptionItem {
  price: {
    id: string;
    currency: string;
    unit_amount: number | null;
    livemode: boolean;
    recurring: { interval: string; interval_count: number } | null;
  };
  quantity: number | null;
  current_period_end: number | null;
}

export interface BillingSubscription {
  id: string;
  status: string;
  customer: string;
  livemode: boolean;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  cancellation_reason: string | null;
  metadata: Record<string, string>;
  items: BillingSubscriptionItem[];
}

export interface BillingEvent {
  account?: string;
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  object: BillingEventObject;
}

export interface BillingEventObject {
  id: string | null;
  mode: string | null;
  client_reference_id: string | null;
  subscription: string | null;
  metadata: Record<string, string>;
}

export interface CreateCheckoutSessionParams {
  priceId: string;
  clientReferenceId: string;
  customerEmail: string | null;
  customer?: string;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  expiresAt: number;
  attemptId?: string;
  generation?: number;
}

export interface BillingStripeClient {
  retrievePrice(priceId: string): Promise<BillingPrice>;
  retrieveSubscription(subscriptionId: string): Promise<BillingSubscription>;
  createCheckoutSession(
    params: CreateCheckoutSessionParams,
  ): Promise<{ id: string; url: string | null }>;
  constructEvent(rawBody: string, signature: string): BillingEvent;
}

export const BILLING_STRIPE_API_VERSION = "2026-04-22.dahlia" as const;

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function idOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) {
    return str((value as { id: unknown }).id);
  }
  return null;
}

function stringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string") out[k] = v;
    }
  }
  return out;
}

function subscriptionRefOf(obj: Record<string, unknown>): string | null {
  const direct = idOf(obj.subscription);
  if (direct) return direct;
  const parent = obj.parent as
    | { subscription_details?: { subscription?: unknown } }
    | null
    | undefined;
  return idOf(parent?.subscription_details?.subscription);
}

export const BILLING_STRIPE_TIMEOUT_MS = 15_000;
export const BILLING_STRIPE_MAX_NETWORK_RETRIES = 1;
export const STRIPE_NODE_MAX_RETRY_WAIT_SECONDS = 60;
export function billingStripeWorstCaseCallMs() {
  return (
    BILLING_STRIPE_TIMEOUT_MS * (1 + BILLING_STRIPE_MAX_NETWORK_RETRIES) +
    BILLING_STRIPE_MAX_NETWORK_RETRIES * STRIPE_NODE_MAX_RETRY_WAIT_SECONDS * 1000
  );
}

export function createBillingStripeClient(
  env: Readonly<Record<string, string | undefined>>,
) {
  const secret = env.HONE_BILLING_STRIPE_SECRET_KEY;
  if (!secret) {
    throw new Error("HONE_BILLING_STRIPE_SECRET_KEY is not set.");
  }
  if (process.env.KAPPA_OWNER_ACCEPTANCE === "true" && !/^(sk|rk)_test_/.test(secret)) {
    throw new Error("Kappa requires a Stripe test-mode billing key.");
  }
  const live = isBillingLive(env);
  if (live && !env.HONE_BILLING_ACCOUNT_ID) {
    throw new Error("Live subscription billing requires HONE_BILLING_ACCOUNT_ID.");
  }
  const webhookSecret = env.HONE_BILLING_WEBHOOK_SECRET;
  const stripe = new Stripe(secret, {
    apiVersion: BILLING_STRIPE_API_VERSION,
    typescript: true,
    appInfo: { name: "Hone billing" },
    timeout: BILLING_STRIPE_TIMEOUT_MS,
    maxNetworkRetries: BILLING_STRIPE_MAX_NETWORK_RETRIES,
  });

  function updateSubscription(id: string, params: Stripe.SubscriptionUpdateParams, key: string) {
    return stripe.subscriptions.update(id, params, { idempotencyKey: key });
  }

  async function ownedSubscription(change: TierChange | CancelChange) {
    const sub = await stripe.subscriptions.retrieve(change.subscription);
    if (sub.id !== change.subscription || sub.livemode !== live || idOf(sub.customer) !== change.customer ||
        sub.metadata.hone_attempt_id !== change.attempt || sub.metadata.hone_user_id !== change.user) {
      throw new Error("Unexpected billing subscription");
    }
    return sub;
  }

  return {
    billingProfile: (customer: string, subscription: string) => readBillingProfile(stripe, customer, subscription, live),
    billingInvoices: (customer: string, subscription: string, after?: string) => readBillingInvoices(stripe, customer, subscription, live, after),
    paymentRecovery: (customer: string, subscription: string, invoice: string) => readPaymentRecovery(stripe, customer, subscription, invoice, live),

    async applyOwnerChange(change: TierChange): Promise<"applied" | "refused"> {
      const sub = await ownedSubscription(change);
      if (sub.status === "canceled") {
        const held = sub.items.data[0]?.price.id;
        const targetPrice = resolvePlanPriceId(change.target, env);
        return parsePlanKey(sub.metadata.hone_plan) === change.target && !!targetPrice && held === targetPrice
          && !sub.items.has_more && sub.items.data.length === 1 ? "applied" : "refused";
      }
      const target = change.target;
      const priceId = resolvePlanPriceId(target, env);
      if (!priceId) throw new Error("Tier price unavailable");
      const item = sub.items.data[0];
      const current = parsePlanKey(sub.metadata.hone_plan);
      if (!current || sub.items.has_more || sub.items.data.length !== 1 || item.quantity !== 1 ||
          item.price.id !== resolvePlanPriceId(current, env) || item.price.livemode !== live) return "refused";
      if (current === target) return "applied";
      if (sub.status !== "active" || sub.cancel_at || sub.cancel_at_period_end || sub.pending_update || sub.schedule ||
          current !== change.plan) return "refused";
      const price = billingPrice(await stripe.prices.retrieve(priceId, PRICE_READ));
      if (priceRefusal(price, priceId, PLANS[target], live)) throw new Error("Unexpected tier price");
      const updated = await updateSubscription(sub.id, {
        items: [{ id: item.id, price: priceId, quantity: 1 }],
        proration_behavior: "none", payment_behavior: "error_if_incomplete",
        metadata: { hone_plan: target },
      }, "hone-tier-" + change.id);
      if (updated.id !== sub.id || updated.metadata.hone_plan !== target || updated.items.data[0]?.price.id !== priceId) {
        throw new Error("Tier change unconfirmed");
      }
      return "applied";
    },

    async applyCancelSchedule(change: CancelChange): Promise<{ outcome: "scheduled" | "resumed" | "canceled"; cancelAt: number | null }> {
      const sub = await ownedSubscription(change);
      if (sub.status === "canceled") return { outcome: "canceled", cancelAt: null };
      const periodEnd = (s: { cancel_at: number | null; cancel_at_period_end: boolean; items: { data: Array<{ current_period_end?: number | null }> } }) =>
        s.cancel_at ?? (s.cancel_at_period_end ? s.items.data[0]?.current_period_end ?? null : null);
      if (change.target === "cancel") {
        const held = periodEnd(sub);
        if (held !== null) return { outcome: "scheduled", cancelAt: held };
        const updated = await updateSubscription(sub.id, { cancel_at_period_end: true }, "hone-cancel-" + change.id);
        const end = updated.id === sub.id ? periodEnd(updated) : null;
        if (end === null) throw new Error("Cancellation unconfirmed");
        return { outcome: "scheduled", cancelAt: end };
      }
      if (periodEnd(sub) === null) return { outcome: "resumed", cancelAt: null };
      const updated = await updateSubscription(sub.id, sub.cancel_at_period_end ? { cancel_at_period_end: false } : { cancel_at: "" },
        "hone-resume-" + change.id);
      if (updated.id !== sub.id || periodEnd(updated) !== null) throw new Error("Undo unconfirmed");
      return { outcome: "resumed", cancelAt: null };
    },

    async canEditTaxId(configuration: string) {
      const config = await stripe.billingPortal.configurations.retrieve(configuration);
      const feature = config.features.customer_update;
      return config.active && config.livemode === live && feature.enabled && feature.allowed_updates.includes("tax_id");
    },

    async readInvoice(id: string) {
      const inv = await stripe.invoices.retrieve(id, { expand: ["payments"] });
      return {
        id: inv.id,
        live: inv.livemode,
        subscription: idOf(inv.parent?.subscription_details?.subscription),
        customer: idOf(inv.customer),
        reason: inv.billing_reason,
        status: inv.status,
        created: inv.created,
        currency: inv.currency,
        total: inv.total,
        amountPaid: inv.amount_paid,
        price:
          inv.lines.data.length === 1 && !inv.lines.has_more
            ? idOf(inv.lines.data[0].pricing?.price_details?.price)
            : null,
        collected: (inv.payments?.data ?? [])
          .filter(
            (p) =>
              p.status === "paid" &&
              p.currency === inv.currency &&
              p.payment.type === "payment_intent",
          )
          .reduce((sum, p) => sum + (p.amount_paid ?? 0), 0),
      };
    },

    async readNoticeInvoice(id: string) {
      const invoice = await stripe.invoices.retrieve(id);
      const line = invoice.lines.data[0];
      return {
        id: invoice.id,
        live: invoice.livemode,
        customer: idOf(invoice.customer),
        subscription: idOf(invoice.parent?.subscription_details?.subscription),
        status: invoice.status,
        number: invoice.number,
        currency: invoice.currency,
        amountPaid: invoice.amount_paid,
        amountRemaining: invoice.amount_remaining,
        total: invoice.total,
        subtotal: invoice.subtotal,
        tax: (invoice.total_taxes ?? []).reduce((sum, part) => sum + part.amount, 0),
        paidAt: invoice.status_transitions.paid_at,
        price: idOf(line?.pricing?.price_details?.price),
        period: line?.period,
        hostedUrl: invoice.hosted_invoice_url ?? null,
      };
    },

    async findAttemptSession(attempt: {
      id: string;
      created: number;
      session: string | null;
      customer?: string | null;
    }) {
      if (attempt.session)
        return stripe.checkout.sessions.retrieve(attempt.session);
      for await (const session of stripe.checkout.sessions.list({
        created: { gte: attempt.created - 60 },
        ...(attempt.customer ? { customer: attempt.customer } : {}),
        limit: 100,
      })) {
        if ((session.metadata?.hone_restart_id ?? session.metadata?.hone_attempt_id) === attempt.id) return session;
      }
      return null;
    },

    async ownerPortal(
      customer: string,
      returnUrl: string,
      configuration: string,
      cardUpdate?: { subscription: string },
    ) {
      let useCardFlow = false;
      if (cardUpdate) {
        const sub = await stripe.subscriptions.retrieve(cardUpdate.subscription);
        if (sub.livemode !== live || sub.id !== cardUpdate.subscription || idOf(sub.customer) !== customer) {
          throw new Error("Unexpected billing subscription");
        }
        useCardFlow = !sub.default_payment_method && !sub.default_source;
      }
      return (
        await stripe.billingPortal.sessions.create({
          customer,
          configuration,
          return_url: returnUrl,
          ...(useCardFlow && {
            flow_data: {
              type: "payment_method_update",
              after_completion: { type: "redirect", redirect: { return_url: returnUrl } },
            },
          }),
        })
      ).url;
    },

    async retrievePrice(priceId: string) {
      return billingPrice(await stripe.prices.retrieve(priceId, PRICE_READ));
    },

    async retrieveSubscription(subscriptionId: string) {
      const s = await stripe.subscriptions.retrieve(subscriptionId);
      return {
        id: s.id,
        status: s.status,
        customer: idOf(s.customer) ?? "",
        livemode: s.livemode,
        cancel_at_period_end: s.cancel_at_period_end,
        cancel_at: s.cancel_at ?? null,
        cancellation_reason: s.cancellation_details?.reason ?? null,
        metadata: stringMap(s.metadata),
        items: s.items.data.map((item) => ({
          price: {
            id: item.price.id,
            currency: item.price.currency,
            unit_amount: item.price.unit_amount,
            livemode: item.price.livemode,
            recurring: item.price.recurring
              ? {
                  interval: item.price.recurring.interval,
                  interval_count: item.price.recurring.interval_count,
                }
              : null,
          },
          quantity: item.quantity ?? null,
          current_period_end: item.current_period_end ?? null,
        })),
      };
    },

    async createCheckoutSession(params: CreateCheckoutSessionParams) {
      const session = await stripe.checkout.sessions.create(
        {
          mode: "subscription",
          line_items: [{ price: params.priceId, quantity: 1 }],
          client_reference_id: params.clientReferenceId,
          ...(params.customer ? { customer: params.customer } : params.customerEmail
            ? { customer_email: params.customerEmail }
            : {}),
          metadata: params.metadata,
          subscription_data: { metadata: params.metadata },
          success_url: params.successUrl,
          cancel_url: params.cancelUrl,
          expires_at: params.expiresAt,
          automatic_tax: { enabled: false },
          payment_method_types: ["card"],
          adaptive_pricing: { enabled: false },
          wallet_options: { link: { display: "never" } },
        },
        params.attemptId
          ? { idempotencyKey: "hone-signup-" + params.attemptId + "-" + (params.generation ?? params.expiresAt) }
          : undefined,
      );
      return { id: session.id, url: session.url };
    },

    constructEvent(rawBody: string, signature: string): BillingEvent {
      if (!webhookSecret) {
        throw new Error("HONE_BILLING_WEBHOOK_SECRET is not set.");
      }
      const e = stripe.webhooks.constructEvent(
        rawBody,
        signature,
        webhookSecret,
      );
      const obj = e.data.object as unknown as Record<string, unknown>;
      return {
        id: e.id,
        type: e.type,
        account: e.account ?? e.context?.toString(),
        created: e.created,
        livemode: e.livemode,
        object: {
          id: str(obj.id),
          mode: str(obj.mode),
          client_reference_id: str(obj.client_reference_id),
          subscription: subscriptionRefOf(obj),
          metadata: stringMap(obj.metadata),
        },
      };
    },
  };
}
