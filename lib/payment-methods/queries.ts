import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { dbErrorCode } from "@/lib/logging/error-class";

// Security: studioId and clientId must come from the practitioner session, never from input.
export type ActiveCardSummary = {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  addedAt: string;
  cardAuthorizationSignatureId: string | null;
};

export async function readActiveCardForStudioClient(
  studioId: string,
  clientId: string,
): Promise<ActiveCardSummary | null | undefined> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_payment_methods")
    .select(
      "id, brand, last4, exp_month, exp_year, added_at, card_authorization_signature_id",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    // Mode-scoped (post-live-billing cleanup): a client's TEST card must not
    // display as the active card while the runtime is LIVE (and vice versa).
    .eq("stripe_livemode", inferStripeLivemode())
    .eq("status", "active")
    .order("added_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(
      JSON.stringify({
        event: "active_card_lookup_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return undefined;
  }
  if (!data) return null;
  return {
    id: data.id as string,
    brand: data.brand as string,
    last4: data.last4 as string,
    expMonth: data.exp_month as number,
    expYear: data.exp_year as number,
    addedAt: data.added_at as string,
    cardAuthorizationSignatureId:
      (data.card_authorization_signature_id as string | null) ?? null,
  };
}

export async function getActiveCardForStudioClient(
  studioId: string,
  clientId: string,
): Promise<ActiveCardSummary | null> {
  return (await readActiveCardForStudioClient(studioId, clientId)) ?? null;
}
