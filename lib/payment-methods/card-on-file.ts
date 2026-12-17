import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import {
  getCardAuthorizationCapability,
  type CardAuthorizationCapability,
} from "@/lib/consent/queries";
import { dbErrorCode, thrownErrorClass, type ThrownErrorClass } from "@/lib/logging/error-class";

export type CardOnFileStatus = "card_on_file" | "no_card" | "unavailable";

export type CardOnFileLoad =
  | { ok: true; clientsWithActiveCard: Set<string> }
  | { ok: false };

export async function getCardOnFileStatuses(
  studioId: string,
  clientIds: ReadonlyArray<string>,
): Promise<CardOnFileLoad> {
  const uniqueClientIds = [...new Set(clientIds)];
  if (uniqueClientIds.length === 0) {
    return { ok: true, clientsWithActiveCard: new Set<string>() };
  }

  let data: Array<{ client_id: string }> | null = null;
  let error: { code?: string } | null = null;
  let thrownClass: ThrownErrorClass | null = null;
  try {
    const admin = createAdminClient();
    const res = await admin
      .from("client_payment_methods")
      .select("client_id")
      .eq("studio_id", studioId)
      .in("client_id", uniqueClientIds)
      .eq("stripe_livemode", inferStripeLivemode())
      .eq("status", "active");
    data = res.data as Array<{ client_id: string }> | null;
    error = res.error;
  } catch (thrown) {
    thrownClass = thrownErrorClass(thrown);
    error = { code: "card_on_file_client_unavailable" };
  }

  if (error) {
    console.error(
      JSON.stringify({
        event: "card_on_file_batch_lookup_failed",
        code: thrownClass ? "card_on_file_client_unavailable" : dbErrorCode(error),
        ...(thrownClass ? { errorClass: thrownClass } : {}),
        client_count: uniqueClientIds.length,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false };
  }

  const clientsWithActiveCard = new Set<string>();
  for (const row of data ?? []) {
    clientsWithActiveCard.add(row.client_id);
  }
  return { ok: true, clientsWithActiveCard };
}

export async function studioOffersCardOnFile(
  studioId: string,
): Promise<CardAuthorizationCapability> {
  return getCardAuthorizationCapability(studioId);
}

export async function loadCardOnFileForStudio(
  studioId: string,
  clientIds: ReadonlyArray<string>,
): Promise<CardOnFileLoad | null> {
  if (clientIds.length === 0) return null;

  const capability = await studioOffersCardOnFile(studioId);

  // Constraint: an unknown capability read is not "off"; do not hide the card UX.
  if (!capability.ok) return { ok: false };

  if (!capability.enabled) return null;

  return getCardOnFileStatuses(studioId, clientIds);
}

export function resolveCardOnFileStatus(
  load: CardOnFileLoad | null,
  clientId: string,
): CardOnFileStatus | null {
  if (load === null) return null;
  if (!load.ok) return "unavailable";
  return load.clientsWithActiveCard.has(clientId) ? "card_on_file" : "no_card";
}

export function shouldOfferPortalLink(status: CardOnFileStatus | null): boolean {
  return status === "no_card";
}
