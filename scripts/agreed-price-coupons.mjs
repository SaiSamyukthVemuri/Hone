#!/usr/bin/env node
// Constraint: Stripe's test mode only; dry run unless --apply; it adds a missing coupon and never changes or deletes one.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openStripeTestClient } from "./lib/stripe-test-client.mjs";

export const STRIPE_API_VERSION = "2026-04-22.dahlia";
const PLANS = [["solo", 4900], ["studio", 9900]];
const LENGTHS = [["1m", { duration: "once" }], ["3m", { duration: "repeating", duration_in_months: 3 }], ["ongoing", { duration: "forever" }]];
export const COUPONS = PLANS.flatMap(([plan, price]) => LENGTHS.map(([length, lasts]) => ({
  id: `hone_1usd_${plan}_${length}`, name: "Agreed price: $1 per month", currency: "usd", amount_off: price - 100, ...lasts,
})));

const same = (wanted, found) => found.valid === true && found.livemode === false && found.currency === wanted.currency &&
  found.amount_off === wanted.amount_off && found.duration === wanted.duration && (found.duration_in_months ?? null) === (wanted.duration_in_months ?? null);

export async function setUpCoupons(stripe, apply) {
  const lines = [];
  for (const coupon of COUPONS) {
    const found = await stripe.coupons.retrieve(coupon.id).catch((error) => {
      if (error?.code === "resource_missing") return null;
      throw error;
    });
    if (found) lines.push([coupon.id, same(coupon, found) ? "right" : "WRONG"]);
    else if (apply) lines.push([coupon.id, same(coupon, await stripe.coupons.create(coupon)) ? "made" : "WRONG"]);
    else lines.push([coupon.id, "missing"]);
  }
  return lines;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    console.error("usage: agreed-price-coupons.mjs [--apply]   env: HONE_BILLING_STRIPE_SECRET_KEY, a Stripe test key");
    process.exit(2);
  }
  try {
    const stripe = await openStripeTestClient(process.env.HONE_BILLING_STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
    const lines = await setUpCoupons(stripe, args.includes("--apply"));
    for (const [id, state] of lines) console.log(state.padEnd(8), id);
    process.exit(lines.some(([, state]) => state === "WRONG") ? 1 : 0);
  } catch (error) {
    console.error("Stripe did not finish: " + (error?.code ?? error?.type ?? error?.message ?? "unknown"));
    process.exit(1);
  }
}
