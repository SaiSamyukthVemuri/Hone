import "server-only";
import type { DeskIdentity } from "@/lib/desk/guard";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { inferStripeLivemode } from "@/lib/stripe/server";

// Security: callers resolve the client in the authenticated studio or invitation scope.
export async function verifySavedBookingCard(studioId: string, clientId: string, mode: "live" | "test") {
  try {
    const livemode = mode === "live";
    if (livemode !== inferStripeLivemode()) return false;
    const db = createAdminClient();
    const { data: saved, error } = await db.from("client_payment_methods")
      .select("stripe_account_id, stripe_customer_id, stripe_payment_method_id")
      .eq("studio_id", studioId).eq("client_id", clientId).eq("status", "active")
      .eq("stripe_livemode", livemode).single();
    if (error || !saved?.stripe_account_id || !saved.stripe_customer_id || !saved.stripe_payment_method_id) return false;
    const stripe = await getSessionPaymentStripe(studioId, "new_money", { accountId: saved.stripe_account_id, livemode });
    const method = await stripe.paymentMethods.retrieve(saved.stripe_payment_method_id, {}, { stripeAccount: saved.stripe_account_id });
    const customer = typeof method.customer === "string" ? method.customer : method.customer?.id;
    const now = new Date();
    return method.id === saved.stripe_payment_method_id && method.type === "card" && method.livemode === livemode
      && customer === saved.stripe_customer_id && !!method.card
      && method.card.exp_month >= 1 && method.card.exp_month <= 12
      && Date.UTC(method.card.exp_year, method.card.exp_month, 1) > now.getTime();
  } catch {
    return false;
  }
}

// Security: the desk receives only a booking verdict, never payment identifiers.
export async function verifyDeskBookingCard(identity: DeskIdentity, clientId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().from("studios")
      .select("booking_all_card_mode").eq("id", identity.studioId).single();
    if (error || !data) return false;
    const mode = data.booking_all_card_mode;
    if (mode === null) return true;
    if (mode !== "live" && mode !== "test") return false;
    return verifySavedBookingCard(identity.studioId, clientId, mode);
  } catch {
    return false;
  }
}
