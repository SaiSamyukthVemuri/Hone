import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensurePractitionerNotification } from "@/lib/notifications/practitioner-notifications";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { dbErrorCode } from "@/lib/logging/error-class";
import { notificationClientName, readClientNameFields } from "@/lib/notifications/client-name";

export function buildCardChangeNotification(input: {
  clientName: string;
  brand: string;
  last4: string;
  isReplacement: boolean;
  clientId: string;
}): {
  eventType: "card_added" | "card_replaced";
  title: string;
  body: string;
  href: string;
} {
  const { clientName, brand, last4, isReplacement, clientId } = input;
  const eventType = isReplacement ? "card_replaced" : "card_added";
  const title = isReplacement ? "Card replaced on file" : "Card added on file";
  const body = isReplacement
    ? `${clientName} replaced the card on file with ${brand} ending in ${last4}.`
    : `${clientName} added ${brand} ending in ${last4}.`;
  const href = `/clients/${clientId}?tab=billing`;
  return { eventType, title, body, href };
}

export type EnsureCardChangeNotificationParams = {
  studioId: string;
  clientId: string;
  livemode: boolean;
  setupIntentId: string;
};

export async function ensureCardChangeNotification(
  admin: SupabaseClient,
  params: EnsureCardChangeNotificationParams,
): Promise<{
  eventType: "card_added" | "card_replaced";
  deduped: boolean;
  skipped?: "no_active_owner";
}> {
  const { studioId, clientId, livemode, setupIntentId } = params;

  const { data: card, error: cardErr } = await admin
    .from("client_payment_methods")
    .select("brand, last4")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("stripe_livemode", livemode)
    .eq("stripe_setup_intent_id", setupIntentId)
    .eq("status", "active")
    .maybeSingle();
  if (cardErr) {
    throw new Error(
      `card_change_card_lookup_failed:${dbErrorCode(cardErr)}`,
    );
  }
  if (!card) {
    throw new Error("card_change_card_row_missing");
  }

  const { count, error: countErr } = await admin
    .from("client_payment_methods")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("stripe_livemode", livemode);
  if (countErr) {
    throw new Error(
      `card_change_history_count_failed:${dbErrorCode(countErr)}`,
    );
  }
  const isReplacement = (count ?? 0) > 1;

  const { fields: clientFields, failure: clientFailure } = await readClientNameFields(admin, studioId, clientId);
  if (clientFailure) {
    throw new Error(
      `card_change_client_lookup_failed:${dbErrorCode(clientFailure)}`,
    );
  }
  const clientName = notificationClientName(clientFields);

  const { eventType, title, body, href } = buildCardChangeNotification({
    clientName,
    brand: card.brand as string,
    last4: card.last4 as string,
    isReplacement,
    clientId,
  });

  const { data: owner, error: ownerErr } = await admin
    .from("practitioners")
    .select("id")
    .eq("studio_id", studioId)
    .eq("role", "owner")
    .eq("active", true)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (ownerErr) {
    throw new Error(`card_change_owner_lookup_failed:${dbErrorCode(ownerErr)}`);
  }
  if (!owner) {
    await recordOpsAlert({
      severity: "warning",
      event: "card_change_notice_skipped_no_active_owner",
      message: "A card-change notice was not delivered: the studio has no active owner.",
      studioId,
      safeDetails: { setupIntentId },
    });
    return { eventType, deduped: false, skipped: "no_active_owner" as const };
  }

  const dedupeKey = `stripe:setup_intent:${livemode ? "live" : "test"}:${setupIntentId}`;
  const { deduped } = await ensurePractitionerNotification(admin, {
    studioId,
    practitionerId: owner.id as string, // owner only (WS-D)
    eventType,
    title,
    body,
    appointmentId: null,
    clientId,
    href,
    dedupeKey,
  });

  return { eventType, deduped };
}
