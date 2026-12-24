import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { deliverInvitation, recordObservedDelivery } from "@/lib/waitlist/invite-to-book-adapter";
import type { IssuedInvitation } from "@/lib/waitlist/over-invite-port";
import type { DeliveryState } from "@/lib/waitlist/over-invite-worker";
import type { Reader } from "@/lib/waitlist/over-invite-shown";

async function storedAddress(reader: Reader | undefined, studioId: string, entryId: string): Promise<string | null> {
  if (!reader) return null;
  const { data, error } = await reader.from("new_client_waitlist_entries").select("email,status").eq("id", entryId).eq("studio_id", studioId).maybeSingle();
  if (error || !data) return null;
  const row = data as { email?: unknown };
  return typeof row.email === "string" && row.email.length > 0 ? row.email : null;
}

export async function deliverIssued(studioId: string, issued: IssuedInvitation, entryId: string, reader?: Reader): Promise<DeliveryState> {
  const admin = createAdminClient();
  const { data: studio } = await admin
    .from("studios")
    .select("id,name,timezone,postcare_contact_email,owner_email")
    .eq("id", studioId)
    .maybeSingle();
  if (!studio) return "unknown";
  const recipientEmail = issued.deliveryEmail ?? (await storedAddress(reader, studioId, entryId));
  if (!recipientEmail) return "refused";
  const attempt = await deliverInvitation({
    studio: {
      id: studioId,
      name: (studio as { name?: string | null }).name ?? null,
      timezone: (studio as { timezone?: string | null }).timezone ?? null,
      postcare_contact_email: (studio as { postcare_contact_email?: string | null }).postcare_contact_email ?? null,
      owner_email: (studio as { owner_email?: string | null }).owner_email ?? null,
    },
    invitationId: issued.invitationId,
    recipientEmail,
    rawToken: issued.rawToken,
    issuedAt: issued.issuedAt,
    expiresAt: issued.expiresAt,
  });
  await recordObservedDelivery(studioId, issued.invitationId, attempt);
  return attempt.state === "accepted" ? "accepted" : attempt.state === "refused" ? "refused" : "unknown";
}
