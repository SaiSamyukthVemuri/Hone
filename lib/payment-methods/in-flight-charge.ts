import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { dbErrorCode } from "@/lib/logging/error-class";

// Constraint: a charge attempt pins its card, so card changes wait while one is in flight.
export const IN_FLIGHT_CHARGE_STATUSES = ["ready", "pending_stripe"] as const;

// Security: studioId and clientId come from the verified session, never from input.
export async function readCardChargeInFlight(studioId: string, clientId: string): Promise<boolean | undefined> {
  const { data, error } = await createAdminClient()
    .from("payment_charge_attempts")
    .select("id")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("stripe_livemode", inferStripeLivemode())
    .in("status", [...IN_FLIGHT_CHARGE_STATUSES])
    .limit(1);
  if (error) {
    console.error(JSON.stringify({ event: "card_charge_in_flight_lookup_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return undefined;
  }
  return (data ?? []).length > 0;
}
