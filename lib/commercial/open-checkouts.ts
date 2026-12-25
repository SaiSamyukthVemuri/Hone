import "server-only";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { CHECKOUT_SESSION_TTL_SECONDS } from "@/lib/subscriptions/checkout-session";
import type { Admin } from "./server";

export type Closing = "closed" | "paying" | "failed";

// Constraint: runs before and after an acceptance, so no page with an older price can still be paid.
export async function closeOpenCheckouts(admin: Admin, studioId: string): Promise<Closing> {
  if (!process.env.HONE_BILLING_STRIPE_SECRET_KEY) return "closed";
  try {
    const { closed, paid } = await createBillingStripeClient(process.env).closeStudioCheckouts(studioId, Math.floor(Date.now() / 1000) - CHECKOUT_SESSION_TTL_SECONDS - 60);
    for (const { id, attempt, user } of closed) {
      const { error } = await admin.rpc("expire_hone_checkout", { p_attempt: attempt, p_user: user, p_session: id, p_generation: null });
      if (error) throw error;
    }
    return paid ? "paying" : "closed";
  } catch (error) {
    console.error(JSON.stringify({ event: "open_checkout_not_closed", ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    return "failed";
  }
}
