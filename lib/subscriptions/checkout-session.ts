import { stripeErrorFields } from "@/lib/logging/error-class";
import type { BillingPrice, BillingStripeClient } from "./billing-client";
import { isBillingLive } from "./billing-mode";
import {
  PLANS,
  type PlanKey,
  checkoutAllowedFor,
  isSubscriptionTestBuyer,
  parsePlanKey,
  restartCheckoutAllowed,
  resolvePlanPriceId,
  type PlanDefinition,
  type SubscriptionEnv,
} from "./plans";

export type CheckoutRefusal =
  | "checkout_disabled"
  | "unauthenticated"
  | "already_subscribed"
  | "checkout_in_progress"
  | "unknown_plan"
  | "price_not_configured"
  | "invalid_origin"
  | "price_unavailable"
  | "checkout_unavailable"
  | "price_mismatch"
  | "price_inactive"
  | "price_not_recurring"
  | "price_currency"
  | "price_interval"
  | "price_amount"
  | "price_mode_mismatch"
  | "price_currency_options"
  | "price_tax_behavior"
  | "product_tax_code";

export type CheckoutResult =
  | { ok: true; sessionId: string; url: string; reused: boolean }
  | { ok: false; reason: CheckoutRefusal };

export interface ExistingCheckoutState {
  hasOpenSubscription: boolean;
  openSession: {
    id: string;
    url: string;
    plan: PlanKey;
    expiresAt: number;
  } | null;
}

export const CHECKOUT_SESSION_TTL_SECONDS = 31 * 60;

export const CHECKOUT_LEASE_SECONDS = 120;

export const SAAS_BUSINESS_TAX_CODE = "txcd_10103001";

export interface CheckoutRequest {
  client: BillingStripeClient;
  env: SubscriptionEnv;
  plan: unknown;
  user: { id: string; email?: string | null } | null;
  origin: string;
  existing?: ExistingCheckoutState;
  nowSeconds?: number;
  attemptId?: string;
  country?: "CA" | "US";
  generation?: number;
  restart?: { id: string; customer: string };
  returnPaths?: { success: string; cancel: string };
}

export function priceRefusal(
  price: BillingPrice,
  expectedId: string,
  plan: PlanDefinition,
  live: boolean,
): CheckoutRefusal | null {
  if (price.id !== expectedId) return "price_mismatch";
  if (!price.active) return "price_inactive";
  if (price.type !== "recurring" || price.recurring === null) {
    return "price_not_recurring";
  }
  if (price.currency !== plan.currency) return "price_currency";
  if (price.currency_options.some((c) => c !== price.currency)) return "price_currency_options";
  if (
    price.recurring.interval !== plan.interval ||
    price.recurring.interval_count !== 1
  ) {
    return "price_interval";
  }
  if (price.unit_amount !== plan.unitAmount) return "price_amount";
  if (price.livemode !== live) return "price_mode_mismatch";
  // Constraint: any other setting lets Stripe put the tax inside the price, so Hone would earn less than agreed.
  if (price.tax_behavior !== "exclusive") return "price_tax_behavior";
  if (price.product_tax_code !== SAAS_BUSINESS_TAX_CODE) return "product_tax_code";
  return null;
}

function cleanOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function refused(reason: CheckoutRefusal, stripeFields: ReturnType<typeof stripeErrorFields> = {}): CheckoutResult {
  console.error(JSON.stringify({ event: "billing_checkout_refused", reason, ...stripeFields, timestamp: new Date().toISOString() }));
  return { ok: false, reason };
}

export async function createSubscriptionCheckout(
  req: CheckoutRequest,
): Promise<CheckoutResult> {
  const enabled = req.restart
    ? restartCheckoutAllowed(req.env)
    : checkoutAllowedFor(req.env, req.user?.email);
  if (!enabled) {
    return { ok: false, reason: "checkout_disabled" };
  }
  if (!req.user || req.user.id.length === 0) {
    return { ok: false, reason: "unauthenticated" };
  }
  const planKey = parsePlanKey(req.plan);
  if (planKey === null) return { ok: false, reason: "unknown_plan" };
  const plan = PLANS[planKey];

  const now = req.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (req.existing?.hasOpenSubscription) {
    return { ok: false, reason: "already_subscribed" };
  }
  const open = req.existing?.openSession ?? null;
  if (open && open.expiresAt > now) {
    if (open.plan === planKey) {
      return { ok: true, sessionId: open.id, url: open.url, reused: true };
    }
    return { ok: false, reason: "checkout_in_progress" };
  }

  const priceId = resolvePlanPriceId(planKey, req.env);
  if (priceId === null) return { ok: false, reason: "price_not_configured" };

  const origin = cleanOrigin(req.origin);
  if (origin === null) return { ok: false, reason: "invalid_origin" };

  let price: BillingPrice;
  try {
    price = await req.client.retrievePrice(priceId);
  } catch (error) {
    return refused("price_unavailable", stripeErrorFields(error));
  }
  let live: boolean;
  try {
    live = isBillingLive(req.env);
  } catch {
    return { ok: false, reason: "checkout_unavailable" };
  }
  const refusal = priceRefusal(price, priceId, plan, live);
  if (refusal) return refused(refusal);

  const metadata = { hone_user_id: req.user.id, hone_plan: planKey, ...(req.restart ? { hone_restart_id: req.restart.id } : {}), ...(req.attemptId ? { hone_attempt_id: req.attemptId } : {}), ...(req.country ? { hone_payment_country: req.country } : {}) };
  let session: { id: string; url: string | null };
  try {
    session = await req.client.createCheckoutSession({
      priceId,
      clientReferenceId: req.user.id,
      customerEmail: req.restart ? null : req.user.email ?? null,
      ...(req.restart ? { customer: req.restart.customer } : {}),
      ...(!live && !req.restart && isSubscriptionTestBuyer(req.env, req.user.email) ? { testClock: true } : {}),
      metadata,
      ...(req.attemptId ? { attemptId: req.restart?.id ?? req.attemptId } : {}),
      ...(req.generation !== undefined ? { generation: req.generation } : {}),
      successUrl: origin + (req.restart ? "/settings/subscription?notice=restarting" : req.returnPaths?.success ?? "/no-access?reason=confirming-payment"),
      cancelUrl: origin + (req.restart ? "/settings/subscription" : req.returnPaths?.cancel ?? "/no-access?plan=" + planKey),
      expiresAt: now + CHECKOUT_SESSION_TTL_SECONDS,
    });
  } catch (error) {
    return refused("checkout_unavailable", stripeErrorFields(error));
  }
  if (!session.url) return { ok: false, reason: "price_unavailable" };
  return { ok: true, sessionId: session.id, url: session.url, reused: false };
}
