import Stripe from "stripe";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { logKeyRefusal } from "./key-refusal";
import type { CancelChange, TierChange } from "./subscription-change";
import { parsePlanKey, PLANS, resolvePlanPriceId } from "./plans";
import { priceRefusal } from "./checkout-session";
import { readBillingInvoices, readBillingProfile, readPaymentRecovery } from "./billing-overview";
import { isBillingLive } from "./billing-mode";
import { readReleasePayments, type HeldBinding } from "./held-purchase.mjs";
import type { BillingInvoice } from "./invoice-check";
import { TAX_RATES, taxLines, type InvoiceTaxLine } from "./invoice-taxes";
import { eventFacts, readMoneySince, type MoneyFact } from "./money-facts";
import { addTaxRegistration, endTaxRegistration, readTaxRegistrations, readTaxSettings, type NewTaxRegistration, type TaxEnd } from "./tax-registrations";

export interface BillingPrice {
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number | null;
  type: string;
  livemode: boolean;
  recurring: { interval: string; interval_count: number } | null;
  currency_options: string[];
  tax_behavior: string | null;
  product_tax_code: string | null;
}

export interface BillingCoupon {
  id: string;
  valid: boolean;
  livemode: boolean;
  amount_off: number | null;
  currency: string | null;
  duration: string;
  duration_in_months: number | null;
}

// Constraint: Stripe's default price read hides currency_options and the product, so every price read expands both.
const PRICE_READ = { expand: ["currency_options", "product"] };

function billingPrice(p: Stripe.Price): BillingPrice {
  const product = typeof p.product === "object" && !p.product.deleted ? p.product : null;
  return {
    id: p.id,
    active: p.active,
    currency: p.currency,
    unit_amount: p.unit_amount,
    type: p.type,
    livemode: p.livemode,
    recurring: p.recurring ? { interval: p.recurring.interval, interval_count: p.recurring.interval_count } : null,
    currency_options: Object.keys(p.currency_options ?? {}),
    tax_behavior: p.tax_behavior,
    product_tax_code: idOf(product?.tax_code),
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
  paused?: boolean;
  automatic_tax: { enabled: boolean; disabled_reason: string | null };
  latest_invoice: string | null;
  metadata: Record<string, string>;
  items: BillingSubscriptionItem[];
}

export interface Subscriber {
  subscription: BillingSubscription;
  country: string | null;
  state: string | null;
  renewedAt: number | null;
  anchor: number;
  invoice: { id: string; status: string | null; created: number; taxOn: boolean; tax: number; unfinished: boolean } | null;
}

function billingSubscription(s: Stripe.Subscription): BillingSubscription {
  return {
    id: s.id,
    status: s.status,
    customer: idOf(s.customer) ?? "",
    livemode: s.livemode,
    cancel_at_period_end: s.cancel_at_period_end,
    cancel_at: s.cancel_at ?? null,
    cancellation_reason: s.cancellation_details?.reason ?? null,
    paused: Boolean(s.pause_collection),
    automatic_tax: { enabled: s.automatic_tax.enabled, disabled_reason: s.automatic_tax.disabled_reason },
    latest_invoice: idOf(s.latest_invoice),
    metadata: stringMap(s.metadata),
    items: s.items.data.map((item) => ({
      price: {
        id: item.price.id,
        currency: item.price.currency,
        unit_amount: item.price.unit_amount,
        livemode: item.price.livemode,
        recurring: item.price.recurring
          ? { interval: item.price.recurring.interval, interval_count: item.price.recurring.interval_count }
          : null,
      },
      quantity: item.quantity ?? null,
      current_period_end: item.current_period_end ?? null,
    })),
  };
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
  coupon?: string;
  clientReferenceId: string;
  customerEmail: string | null;
  customer?: string;
  testClock?: boolean;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  expiresAt: number;
  attemptId?: string;
  generation?: number;
}

export interface BillingStripeClient {
  retrievePrice(priceId: string): Promise<BillingPrice>;
  retrieveCoupon(id: string): Promise<BillingCoupon>;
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

const discountTotal = (invoice: Pick<Stripe.Invoice, "total_discount_amounts">): number =>
  (invoice.total_discount_amounts ?? []).reduce((sum, part) => sum + part.amount, 0);

function creditFromBalance(invoice: Stripe.Invoice): number {
  return (invoice.ending_balance ?? invoice.starting_balance) - invoice.starting_balance;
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
  stripe.on("response", logKeyRefusal);

  // Constraint: Stripe sets a test clock only when it makes the customer; without one the purchase goes on as usual.
  async function testClockCustomer(params: CreateCheckoutSessionParams): Promise<string | null> {
    const key = (what: string) => (params.attemptId ? { idempotencyKey: `hone-test-${what}-${params.attemptId}-${params.expiresAt}` } : undefined);
    try {
      const clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000), name: "Hone subscription test" }, key("clock"));
      const customer = await stripe.customers.create(
        { email: params.customerEmail ?? undefined, test_clock: clock.id, metadata: { hone_test_customer: "1" } }, key("customer"));
      return customer.id;
    } catch (error) {
      console.error(JSON.stringify({ event: "billing_test_clock_unavailable", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
      return null;
    }
  }

  // Constraint: a price without its own setting follows the account default, and only tax on top is accepted.
  async function readPrice(id: string): Promise<BillingPrice> {
    const price = billingPrice(await stripe.prices.retrieve(id, PRICE_READ));
    if (price.tax_behavior !== "unspecified") return price;
    const { behavior } = await readTaxSettings(stripe, live).catch((error: unknown) => {
      console.error(JSON.stringify({ event: "billing_tax_default_unreadable", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
      return { behavior: null };
    });
    const onTop = behavior === "exclusive" || (behavior === "inferred_by_currency" && price.currency === "usd");
    return onTop ? { ...price, tax_behavior: "exclusive" } : price;
  }

  function updateSubscription(id: string, params: Stripe.SubscriptionUpdateParams, key?: string) {
    return stripe.subscriptions.update(id, params, key ? { idempotencyKey: key } : undefined);
  }

  // Constraint: read only when there is a discount, so a normal invoice needs no extra right on the key.
  async function couponOfInvoice(invoice: Stripe.Invoice): Promise<string | null> {
    if (discountTotal(invoice) === 0) return null;
    const { total_discount_amounts: parts } = await stripe.invoices.retrieve(invoice.id, { expand: ["total_discount_amounts.discount"] });
    const discount = parts?.length === 1 ? parts[0].discount : null;
    return discount && typeof discount !== "string" ? idOf(discount.source?.coupon) : null;
  }

  // Security: a pause and an agreed price are for Stripe test mode only.
  function requireTestKey() {
    if (live) throw new Error("Only in Stripe test mode");
  }

  async function readRenewalPreview(subscription: string) {
    const next = await stripe.invoices.createPreview({ subscription, expand: [TAX_RATES] });
    return {
      live: next.livemode,
      customer: idOf(next.customer),
      subscription: idOf(next.parent?.subscription_details?.subscription),
      currency: next.currency,
      subtotal: next.subtotal,
      discount: discountTotal(next),
      taxes: taxLines(next),
      total: next.total,
      due: next.amount_due,
    };
  }

  // Constraint: only Stripe's two final states count; in every other state the first payment can still open a studio.
  async function withEnd(session: Stripe.Checkout.Session) {
    const id = session.status === "complete" ? idOf(session.subscription) : null;
    const purchaseEnded = id !== null && ["canceled", "incomplete_expired"].includes((await stripe.subscriptions.retrieve(id)).status);
    return { ...session, purchaseEnded };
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
      const price = await readPrice(priceId);
      if (priceRefusal(price, priceId, PLANS[target], live)) throw new Error("Unexpected tier price");
      const updated = await updateSubscription(sub.id, {
        items: [{ id: item.id, price: priceId, quantity: 1 }],
        proration_behavior: "none", payment_behavior: "error_if_incomplete",
        metadata: { hone_plan: target },
        // Constraint: an agreed price is for one plan, so it ends with the change.
        ...(sub.discounts?.length ? { discounts: "" as const } : {}),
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

    async canEditTaxDetails(configuration: string) {
      const config = await stripe.billingPortal.configurations.retrieve(configuration);
      const feature = config.features.customer_update;
      return config.active && config.livemode === live && feature.enabled &&
        feature.allowed_updates.some((update) => update === "address" || update === "tax_id");
    },

    async readInvoice(id: string): Promise<BillingInvoice> {
      const inv = await stripe.invoices.retrieve(id, { expand: ["payments", TAX_RATES] });
      return {
        id: inv.id,
        live: inv.livemode,
        subscription: idOf(inv.parent?.subscription_details?.subscription),
        customer: idOf(inv.customer),
        reason: inv.billing_reason,
        status: inv.status,
        finalizationError: inv.last_finalization_error?.code ?? null,
        created: inv.created,
        periodStart: inv.lines.data[0]?.period?.start ?? null,
        currency: inv.currency,
        subtotal: inv.subtotal,
        discount: discountTotal(inv),
        coupon: await couponOfInvoice(inv),
        taxes: taxLines(inv),
        total: inv.total,
        automaticTax: { enabled: inv.automatic_tax.enabled, status: inv.automatic_tax.status },
        place: { country: inv.customer_address?.country ?? null, state: inv.customer_address?.state ?? null },
        creditUsed: creditFromBalance(inv),
        creditNotes: inv.pre_payment_credit_notes_amount,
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
        credit: creditFromBalance(invoice) + invoice.pre_payment_credit_notes_amount,
        amountRemaining: invoice.amount_remaining,
        total: invoice.total,
        subtotal: invoice.subtotal,
        discount: discountTotal(invoice),
        tax: (invoice.total_taxes ?? []).reduce((sum, part) => sum + part.amount, 0),
        paidAt: invoice.status_transitions.paid_at,
        price: idOf(line?.pricing?.price_details?.price),
        period: line?.period,
        first: invoice.billing_reason === "subscription_create",
        restart: Boolean(invoice.parent?.subscription_details?.metadata?.hone_restart_id),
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
        return withEnd(await stripe.checkout.sessions.retrieve(attempt.session));
      for await (const session of stripe.checkout.sessions.list({
        created: { gte: attempt.created - 60 },
        ...(attempt.customer ? { customer: attempt.customer } : {}),
        limit: 100,
      })) {
        if ((session.metadata?.hone_restart_id ?? session.metadata?.hone_attempt_id) === attempt.id) return withEnd(session);
      }
      return null;
    },

    // Constraint: every Checkout for a studio names it, so the accepted offer can close the page with the old price.
    async closeStudioCheckouts(studio: string, since: number): Promise<{ closed: { id: string; attempt: string; user: string }[]; paid: boolean }> {
      const closed: { id: string; attempt: string; user: string }[] = [];
      let paid = false;
      for await (const session of stripe.checkout.sessions.list({ created: { gte: since }, limit: 100 })) {
        const names = session.metadata;
        if (names?.hone_studio_id !== studio || session.livemode !== live) continue;
        if (session.status === "complete") paid ||= !(await withEnd(session)).purchaseEnded;
        if (session.status !== "open") continue;
        await stripe.checkout.sessions.expire(session.id);
        if (!names.hone_restart_id) closed.push({ id: session.id, attempt: names.hone_attempt_id, user: names.hone_user_id });
      }
      return { closed, paid };
    },

    async closeCheckout(id: string): Promise<void> {
      await stripe.checkout.sessions.expire(id);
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

    retrievePrice: readPrice,

    async retrieveCoupon(id: string): Promise<BillingCoupon> {
      const { valid, livemode, amount_off, currency, duration, duration_in_months, ...coupon } = await stripe.coupons.retrieve(id);
      return { id: coupon.id, valid, livemode, amount_off, currency, duration, duration_in_months };
    },

    async retrieveSubscription(subscriptionId: string) {
      return billingSubscription(await stripe.subscriptions.retrieve(subscriptionId));
    },

    async customerSubscriptions(customer: string) {
      return (await stripe.subscriptions.list({ customer, limit: 100 })).data.map(billingSubscription);
    },

    // Constraint: two answers are enough to see that a purchase has more than one subscription.
    async subscriptionsOfAttempt(attempt: string) {
      return (await stripe.subscriptions.search({ query: `metadata['hone_attempt_id']:'${attempt}'`, limit: 2 })).data.map(billingSubscription);
    },

    releasePayments: (binding: HeldBinding) => readReleasePayments(stripe, binding),

    async turnTaxOn(subscription: string): Promise<"on" | "no_place"> {
      try {
        // Constraint: no key here, because Stripe would repeat an old refusal after the address was corrected.
        const updated = await updateSubscription(subscription, { automatic_tax: { enabled: true } });
        if (updated.id !== subscription || !updated.automatic_tax.enabled) throw new Error("Automatic tax unconfirmed");
        return "on";
      } catch (error) {
        if (error instanceof Stripe.errors.StripeError && error.code === "customer_tax_location_invalid") return "no_place";
        throw error;
      }
    },

    async setPause(subscription: string, paused: boolean, key: string): Promise<boolean> {
      requireTestKey();
      return Boolean((await updateSubscription(subscription, { pause_collection: paused ? { behavior: "void" } : "" }, key)).pause_collection);
    },

    // Constraint: the same coupon set twice starts its months again, so one that is there already is left alone.
    async setOneCoupon(subscription: string, coupon: string | null, key: string): Promise<boolean> {
      requireTestKey();
      const expand = ["discounts"];
      const wanted = coupon ? [coupon] : [];
      const isSet = ({ discounts }: Stripe.Subscription) =>
        discounts.length === wanted.length && discounts.every((d) => typeof d !== "string" && idOf(d.source.coupon) === coupon);
      if (isSet(await stripe.subscriptions.retrieve(subscription, { expand }))) return true;
      return isSet(await updateSubscription(subscription, { discounts: coupon ? [{ coupon }] : "", expand }, key));
    },

    async hasTaxPlace(customer: string): Promise<boolean> {
      const found = await stripe.customers.retrieve(customer, { expand: ["tax"] });
      const place = found.deleted ? undefined : found.tax?.automatic_tax;
      if (!place || place === "failed") throw new Error("Tax location unconfirmed");
      return place !== "unrecognized_location";
    },

    readRenewalPreview,

    async readNextPayment(subscription: string) {
      const next = await readRenewalPreview(subscription);
      const [last] = next.discount > 0 ? [] : (await stripe.invoices.list({ subscription, limit: 1 })).data;
      return { ...next, endedPrice: last && discountTotal(last) > 0 ? last.subtotal - discountTotal(last) : null };
    },

    async taxesOfInvoiceBefore(subscription: string, invoice: string): Promise<InvoiceTaxLine[] | null> {
      const [before] = (await stripe.invoices.list({ subscription, starting_after: invoice, limit: 1, expand: ["data." + TAX_RATES] })).data;
      return before ? taxLines(before) : null;
    },

    moneyFacts: (event: { type: string; object: { id: string | null } }) => eventFacts(stripe, live, event),
    moneySince: (since: number, save: (facts: MoneyFact[]) => Promise<void>) => readMoneySince(stripe, live, since, save),
    taxSettings: () => readTaxSettings(stripe, live),
    taxRegistrations: () => readTaxRegistrations(stripe, live),
    addTaxRegistration: (entry: NewTaxRegistration, key: string) => addTaxRegistration(stripe, live, entry, key),
    endTaxRegistration: (id: string, at: TaxEnd, key: string) => endTaxRegistration(stripe, live, id, at, key),

    async subscribers(limit: number): Promise<{ list: Subscriber[]; more: boolean }> {
      const list: Subscriber[] = [];
      for await (const sub of stripe.subscriptions.list({ limit: 100, expand: ["data.customer", "data.latest_invoice"] })) {
        if (list.length === limit) return { list, more: true };
        const customer = typeof sub.customer === "object" && !sub.customer.deleted ? sub.customer : null;
        const invoice = typeof sub.latest_invoice === "object" ? sub.latest_invoice : null;
        const periodStart = sub.items.data[0]?.current_period_start ?? sub.start_date;
        list.push({
          subscription: billingSubscription(sub),
          country: customer?.address?.country ?? null,
          state: customer?.address?.state ?? null,
          renewedAt: periodStart > sub.start_date ? periodStart : null,
          anchor: sub.billing_cycle_anchor,
          invoice: invoice && {
            id: invoice.id, status: invoice.status, created: invoice.created, taxOn: invoice.automatic_tax.enabled,
            tax: (invoice.total_taxes ?? []).reduce((sum, part) => sum + part.amount, 0),
            unfinished: invoice.last_finalization_error !== null,
          },
        });
      }
      return { list, more: false };
    },

    async createCheckoutSession(params: CreateCheckoutSessionParams) {
      const customer = params.customer ?? (params.testClock && !live ? await testClockCustomer(params) : null);
      const session = await stripe.checkout.sessions.create(
        {
          mode: "subscription",
          line_items: [{ price: params.priceId, quantity: 1 }],
          ...(params.coupon ? { discounts: [{ coupon: params.coupon }] } : {}),
          client_reference_id: params.clientReferenceId,
          ...(customer ? { customer } : params.customerEmail
            ? { customer_email: params.customerEmail }
            : {}),
          ...(customer ? { customer_update: { address: "auto", name: "auto" } } : {}),
          metadata: params.metadata,
          subscription_data: { metadata: params.metadata },
          success_url: params.successUrl,
          cancel_url: params.cancelUrl,
          expires_at: params.expiresAt,
          automatic_tax: { enabled: true },
          billing_address_collection: "required",
          tax_id_collection: { enabled: true },
          payment_method_types: ["card"],
          adaptive_pricing: { enabled: false },
          wallet_options: { link: { display: "never" } },
        },
        params.attemptId
          ? { idempotencyKey: "hone-signup-" + params.attemptId + "-" + (params.generation ?? params.expiresAt) + (params.testClock && customer ? "-clock" : "") }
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
