import "server-only";
import Stripe from "stripe";
import { runCommand, type Operator } from "@/lib/commercial/server";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { BILLING_STRIPE_API_VERSION, BILLING_STRIPE_TIMEOUT_MS } from "@/lib/subscriptions/billing-client";
import { readSubscriptions } from "./console-reads";

export type PauseResult = "paused" | "resumed" | "unknown" | "refused" | "no_subscription" | "already" | "changed" | "not_here" | "failed";

// Security: pausing is accepted for Stripe test mode only. A live key never gets this far, on any site.
export const canPauseBilling = (env: Readonly<Record<string, string | undefined>> = process.env) => (env.HONE_BILLING_STRIPE_SECRET_KEY ?? "").startsWith("sk_test_");

const client = () => new Stripe(process.env.HONE_BILLING_STRIPE_SECRET_KEY!, { apiVersion: BILLING_STRIPE_API_VERSION, typescript: true, timeout: BILLING_STRIPE_TIMEOUT_MS, maxNetworkRetries: 1 });

async function tellStripe(subscription: string, pause: Stripe.SubscriptionUpdateParams["pause_collection"], key: string): Promise<"done" | "refused" | "unknown"> {
  try {
    const answer = await client().subscriptions.update(subscription, { pause_collection: pause }, { idempotencyKey: key });
    return Boolean(answer.pause_collection) === Boolean(pause) ? "done" : "unknown";
  } catch (error) {
    console.error(JSON.stringify({ event: "billing_pause_stripe_failed", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return error instanceof Stripe.errors.StripeInvalidRequestError ? "refused" : "unknown";
  }
}

const settle = (operator: Operator, studioId: string, pause: string, result: string, reason: string | null) =>
  runCommand(operator, "settle_billing_pause", { p_pause: pause, p_result: result, p_reason: reason }, { action: "billing_pause_" + result, id: studioId });

// Constraint: Stripe voids the invoices made during the pause, so nothing is owed and renewal dates stay.
export async function pauseBilling(operator: Operator, studioId: string, reason: string): Promise<PauseResult> {
  if (!canPauseBilling()) return "not_here";
  const rows = await readSubscriptions(operator.admin, studioId);
  if (!rows) return "failed";
  const sub = rows[0];
  if (!sub || sub.canceledAt) return "no_subscription";
  const asked = await runCommand(operator, "ask_billing_pause", { p_studio: studioId, p_subscription: sub.subscription, p_live: false, p_reason: reason }, { action: "billing_pause_asked", id: studioId });
  if (asked.status !== "asked") return asked.status === "already" || asked.status === "no_subscription" ? asked.status : "failed";
  const pause = String(asked.pause);
  const said = await tellStripe(sub.subscription, { behavior: "void" }, "hone-pause-" + pause);
  if (said === "unknown") return "unknown";
  const settled = await settle(operator, studioId, pause, said === "done" ? "paused" : "failed", null);
  return said === "refused" ? "refused" : settled.status === "paused" ? "paused" : settled.status === "changed" ? "changed" : "unknown";
}

export async function resumeBilling(operator: Operator, studioId: string, reason: string): Promise<PauseResult> {
  if (!canPauseBilling()) return "not_here";
  const { data, error } = await operator.admin.from("hone_billing_pauses").select("id, subscription_id, state").eq("studio_id", studioId).in("state", ["asked", "paused", "resuming"]).maybeSingle();
  if (error) return "failed";
  if (!data) return "changed";
  // Constraint: a pause that was never confirmed is asked for again first, so its true state is known.
  if (data.state === "asked") {
    const first = await pauseBilling(operator, studioId, reason);
    if (first !== "paused") return first;
  }
  if ((await settle(operator, studioId, data.id, "resuming", reason)).status !== "resuming") return "changed";
  const said = await tellStripe(data.subscription_id, "", "hone-resume-" + data.id);
  if (said !== "done") return said === "refused" ? "refused" : "unknown";
  return (await settle(operator, studioId, data.id, "ended", reason)).status === "ended" ? "resumed" : "unknown";
}
