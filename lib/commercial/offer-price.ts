import "server-only";
import Stripe from "stripe";
import { dbErrorCode, stripeErrorFields } from "@/lib/logging/error-class";
import { BILLING_STRIPE_API_VERSION, BILLING_STRIPE_TIMEOUT_MS } from "@/lib/subscriptions/billing-client";
import { parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import type { Admin } from "./server";

// Security: a running subscription is changed in Stripe test mode only. A live key never gets this far.
export const canSetOfferPrice = (env: Readonly<Record<string, string | undefined>> = process.env) => (env.HONE_BILLING_STRIPE_SECRET_KEY ?? "").startsWith("sk_test_");

// Constraint: these are the names that hone_accepted_offer in 0633 gives to the checkout.
export const offerCoupon = (plan: PlanKey, months: number | null) => `hone_1usd_${plan}_${months ? months + "m" : "ongoing"}`;

export type OfferPriceResult = "applied" | "none" | "not_here" | "unsure";

async function tellStripe(subscription: string, coupon: string | null, key: string): Promise<boolean> {
  const stripe = new Stripe(process.env.HONE_BILLING_STRIPE_SECRET_KEY!, { apiVersion: BILLING_STRIPE_API_VERSION, typescript: true, timeout: BILLING_STRIPE_TIMEOUT_MS, maxNetworkRetries: 1 });
  try {
    // Constraint: the same coupon set twice would start its months again, so it is looked for first.
    const now = await stripe.subscriptions.retrieve(subscription, { expand: ["discounts"] });
    const set = now.discounts.map((d) => (typeof d === "string" ? null : typeof d.source.coupon === "string" ? d.source.coupon : d.source.coupon?.id ?? null));
    if (coupon ? set.includes(coupon) : set.length === 0) return true;
    const after = await stripe.subscriptions.update(subscription, { discounts: coupon ? [{ coupon }] : "" }, { idempotencyKey: key });
    return coupon ? after.discounts.length === 1 : after.discounts.length === 0;
  } catch (error) {
    console.error(JSON.stringify({ event: "offer_price_stripe_failed", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return false;
  }
}

// Constraint: an accepted agreement stands. Without an answer from Stripe the price waits for a retry.
export async function applyOfferPrice(admin: Admin, studioId: string): Promise<OfferPriceResult> {
  const { data, error } = await admin.from("hone_offer_prices").select("agreement_id, subscription_id, hone_studio_agreements(plan, arrangement, offer_months, state)")
    .eq("studio_id", studioId).is("applied_at", null).order("asked_at", { ascending: false }).limit(1).maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: "offer_price_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return "unsure";
  }
  const row = data as unknown as { agreement_id: string; subscription_id: string; hone_studio_agreements: { plan: string; arrangement: string; offer_months: number | null; state: string } | null } | null;
  const plan = parsePlanKey(row?.hone_studio_agreements?.plan);
  if (!row || !plan || row.hone_studio_agreements?.state !== "accepted") return "none";
  if (!canSetOfferPrice()) return "not_here";
  const { arrangement, offer_months: months } = row.hone_studio_agreements;
  if (!(await tellStripe(row.subscription_id, arrangement === "one_dollar" ? offerCoupon(plan, months) : null, "hone-offer-price-" + row.agreement_id))) return "unsure";
  const noted = await admin.rpc("note_offer_price", { p_agreement: row.agreement_id });
  return noted.error ? "unsure" : "applied";
}
