import "server-only";
import { dbErrorCode, stripeErrorFields } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { agreedCoupon, parseOfferMonths } from "@/lib/subscriptions/agreed-price";
import { parsePlanKey } from "@/lib/subscriptions/plans";
import type { Admin } from "./server";
import { changesSubscriptions } from "./stripe-test-mode";

export type OfferPriceResult = "applied" | "none" | "not_here" | "unsure" | "late";

// Constraint: Stripe forgets a key after a day. Later, a coupon that has run out would be set again.
const RETRY_MS = 23 * 3_600_000;

async function tellStripe(subscription: string, coupon: string | null, key: string): Promise<boolean> {
  try {
    return await createBillingStripeClient(process.env).setOneCoupon(subscription, coupon, key);
  } catch (error) {
    console.error(JSON.stringify({ event: "offer_price_stripe_failed", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return false;
  }
}

// Constraint: an accepted agreement stands. Without an answer from Stripe the price waits for a retry.
export async function applyOfferPrice(admin: Admin, studioId: string): Promise<OfferPriceResult> {
  const { data, error } = await admin.from("hone_offer_prices").select("agreement_id, subscription_id, asked_at, hone_studio_agreements(plan, arrangement, offer_months, state)")
    .eq("studio_id", studioId).is("applied_at", null).is("ended_at", null).order("asked_at", { ascending: false }).limit(1).maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: "offer_price_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return "unsure";
  }
  const row = data as unknown as { agreement_id: string; subscription_id: string; asked_at: string; hone_studio_agreements: { plan: string; arrangement: string; offer_months: number | null; state: string } | null } | null;
  const plan = parsePlanKey(row?.hone_studio_agreements?.plan);
  if (!row || !plan || row.hone_studio_agreements?.state !== "accepted") return "none";
  if (!changesSubscriptions()) return "not_here";
  const { arrangement } = row.hone_studio_agreements;
  const months = parseOfferMonths(row.hone_studio_agreements.offer_months);
  if (arrangement === "one_dollar" && months === undefined) return "unsure";
  if (arrangement === "one_dollar" && months && !(Date.now() - Date.parse(row.asked_at) < RETRY_MS)) return "late";
  if (!(await tellStripe(row.subscription_id, arrangement === "one_dollar" && months !== undefined ? agreedCoupon({ plan, months }) : null, "hone-offer-price-" + row.agreement_id))) return "unsure";
  const noted = await admin.rpc("note_offer_price", { p_agreement: row.agreement_id });
  if (noted.error) return "unsure";
  if (noted.data !== false) return "applied";
  // Constraint: the plan changed or ended meanwhile, and this coupon must not stay on another plan.
  return (await tellStripe(row.subscription_id, null, "hone-offer-price-undo-" + row.agreement_id)) ? "none" : "unsure";
}
