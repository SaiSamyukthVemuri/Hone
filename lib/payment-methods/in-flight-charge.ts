import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { preparedChargeCutoff } from "@/lib/billing/prepared-charge-expiry";

// Constraint: a sent charge, or a prepared one under 24 hours old, blocks card changes (Sam, #2301).
// Security: studioId and clientId come from the verified session, never from input.
export async function readCardChargeInFlight(studioId: string, clientId: string): Promise<boolean | undefined> {
  const { data, error } = await createAdminClient()
    .from("payment_charge_attempts")
    .select("id")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("stripe_livemode", inferStripeLivemode())
    .or(`status.eq.pending_stripe,and(status.eq.ready,created_at.gt.${preparedChargeCutoff()})`)
    .limit(1);
  if (error) {
    console.error(JSON.stringify({ event: "card_charge_in_flight_lookup_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return undefined;
  }
  return (data ?? []).length > 0;
}
