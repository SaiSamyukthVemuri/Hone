import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { deliverInvitation, recordObservedDelivery } from "@/lib/waitlist/invite-to-book-adapter";
import type { IssuedInvitation } from "@/lib/waitlist/over-invite-port";
import type { DeliveryState } from "@/lib/waitlist/over-invite-worker";
import type { Reader } from "@/lib/waitlist/over-invite-shown";
import { deliveryStudio } from "@/lib/waitlist/delivery/studio";
import { readWithOptionalColumn } from "@/lib/db/missing-column";

type StoredRecipient = { email: string; name: string | null };

async function storedRecipient(reader: Reader | undefined, studioId: string, entryId: string): Promise<StoredRecipient | null> {
  if (!reader) return null;
  const { data, error } = await reader.from("new_client_waitlist_entries").select("email,name,status").eq("id", entryId).eq("studio_id", studioId).maybeSingle();
  if (error || !data) return null;
  const row = data as { email?: unknown; name?: unknown };
  if (typeof row.email !== "string" || row.email.length === 0) return null;
  return { email: row.email, name: typeof row.name === "string" ? row.name : null };
}

export async function deliverIssued(studioId: string, issued: IssuedInvitation, entryId: string, reader?: Reader): Promise<DeliveryState> {
  const admin = createAdminClient();
  const { data: studio, error } = await readWithOptionalColumn("address_visibility", (include) => {
    const columns: string = `id,name,timezone,postcare_contact_email,owner_email,address${include ? ",address_visibility" : ""}`;
    return admin.from("studios").select(columns).eq("id", studioId).maybeSingle();
  });
  if (error || !studio) return "unknown";
  const recipient = issued.deliveryEmail ? { email: issued.deliveryEmail, name: issued.deliveryName } : await storedRecipient(reader, studioId, entryId);
  if (!recipient) return "refused";
  const attempt = await deliverInvitation({
    studio: deliveryStudio(studioId, studio as unknown as Record<string, unknown>),
    invitationId: issued.invitationId,
    recipientEmail: recipient.email,
    recipientName: recipient.name,
    rawToken: issued.rawToken,
    issuedAt: issued.issuedAt,
    expiresAt: issued.expiresAt,
  });
  await recordObservedDelivery(studioId, issued.invitationId, attempt);
  return attempt.state === "accepted" ? "accepted" : attempt.state === "refused" ? "refused" : "unknown";
}
