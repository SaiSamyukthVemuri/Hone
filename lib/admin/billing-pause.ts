import "server-only";
import Stripe from "stripe";
import { runCommand, type Operator } from "@/lib/commercial/server";
import { changesSubscriptions } from "@/lib/commercial/stripe-test-mode";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { readSubscriptions } from "./console-reads";

export type PauseResult = "paused" | "resumed" | "unknown" | "refused" | "no_subscription" | "already" | "changed" | "not_here" | "failed";

async function tellStripe(subscription: string, paused: boolean, key: string): Promise<"done" | "refused" | "unknown"> {
  try {
    return (await createBillingStripeClient(process.env).setPause(subscription, paused, key)) === paused ? "done" : "unknown";
  } catch (error) {
    console.error(JSON.stringify({ event: "billing_pause_stripe_failed", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return error instanceof Stripe.errors.StripeInvalidRequestError ? "refused" : "unknown";
  }
}

const settle = (operator: Operator, studioId: string, pause: string, result: string, reason: string | null) =>
  runCommand(operator, "settle_billing_pause", { p_pause: pause, p_result: result, p_reason: reason }, { action: "billing_pause_" + result, id: studioId });

// Constraint: Stripe voids the invoices made during the pause, so nothing is owed and renewal dates stay.
export async function pauseBilling(operator: Operator, studioId: string, reason: string): Promise<PauseResult> {
  if (!changesSubscriptions()) return "not_here";
  const rows = await readSubscriptions(operator.admin, studioId);
  if (!rows) return "failed";
  const sub = rows[0];
  if (!sub || sub.canceledAt) return "no_subscription";
  const asked = await runCommand(operator, "ask_billing_pause", { p_studio: studioId, p_subscription: sub.subscription, p_live: false, p_reason: reason }, { action: "billing_pause_asked", id: studioId });
  if (asked.status !== "asked") return asked.status === "already" || asked.status === "no_subscription" ? asked.status : "failed";
  const pause = String(asked.pause);
  const said = await tellStripe(sub.subscription, true, "hone-pause-" + pause);
  if (said === "unknown") return "unknown";
  const settled = await settle(operator, studioId, pause, said === "done" ? "paused" : "failed", null);
  return said === "refused" ? "refused" : settled.status === "paused" ? "paused" : settled.status === "changed" ? "changed" : "unknown";
}

export async function resumeBilling(operator: Operator, studioId: string, reason: string): Promise<PauseResult> {
  if (!changesSubscriptions()) return "not_here";
  const { data, error } = await operator.admin.from("hone_billing_pauses").select("id, subscription_id, state").eq("studio_id", studioId).in("state", ["asked", "paused", "resuming"]).maybeSingle();
  if (error) return "failed";
  if (!data) return "changed";
  // Constraint: a pause that was never confirmed is asked for again first, so its true state is known.
  if (data.state === "asked") {
    const first = await pauseBilling(operator, studioId, reason);
    if (first !== "paused") return first;
  }
  if ((await settle(operator, studioId, data.id, "resuming", reason)).status !== "resuming") return "changed";
  const said = await tellStripe(data.subscription_id, false, "hone-resume-" + data.id);
  if (said !== "done") return said === "refused" ? "refused" : "unknown";
  return (await settle(operator, studioId, data.id, "ended", reason)).status === "ended" ? "resumed" : "unknown";
}
