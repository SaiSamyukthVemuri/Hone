import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { deliverInvitation, recordObservedDelivery } from "@/lib/waitlist/invite-to-book-adapter";
import type { IssuedInvitation } from "@/lib/waitlist/over-invite-port";
import type { DeliveryState } from "@/lib/waitlist/over-invite-worker";
import type { Reader } from "@/lib/waitlist/over-invite-shown";
import { deliveryStudio } from "@/lib/waitlist/delivery/studio";
import { readWithOptionalColumn } from "@/lib/db/missing-column";

async function storedAddress(reader: Reader | undefined, studioId: string, entryId: string): Promise<string | null> {
  if (!reader) return null;
  const { data, error } = await reader.from("new_client_waitlist_entries").select("email,status").eq("id", entryId).eq("studio_id", studioId).maybeSingle();
  if (error || !data) return null;
  const row = data as { email?: unknown };
  return typeof row.email === "string" && row.email.length > 0 ? row.email : null;
}

export async function deliverIssued(studioId: string, issued: IssuedInvitation, entryId: string, reader?: Reader): Promise<DeliveryState> {
  const admin = createAdminClient();
  const { data: studio, error } = await readWithOptionalColumn("address_visibility", (include) => {
    const columns: string = `id,name,timezone,postcare_contact_email,owner_email,address${include ? ",address_visibility" : ""}`;
    return admin.from("studios").select(columns).eq("id", studioId).maybeSingle();
  });
  if (error || !studio) return "unknown";
  const recipientEmail = issued.deliveryEmail ?? (await storedAddress(reader, studioId, entryId));
  if (!recipientEmail) return "refused";
  const attempt = await deliverInvitation({
    studio: deliveryStudio(studioId, studio as unknown as Record<string, unknown>),
    invitationId: issued.invitationId,
    recipientEmail,
    rawToken: issued.rawToken,
    issuedAt: issued.issuedAt,
    expiresAt: issued.expiresAt,
  });
  await recordObservedDelivery(studioId, issued.invitationId, attempt);
  return attempt.state === "accepted" ? "accepted" : attempt.state === "refused" ? "refused" : "unknown";
}
