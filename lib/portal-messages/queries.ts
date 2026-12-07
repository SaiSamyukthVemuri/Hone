import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { ClientPortalMessage } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export type PortalMessageForPractitioner = Pick<
  ClientPortalMessage,
  | "id"
  | "subject"
  | "body"
  | "status"
  | "published_at"
  | "client_reviewed_at"
  | "notification_email_sent_at"
  | "notification_email_error"
  | "archived_at"
  | "created_by_practitioner_id"
>;

export async function getPortalMessagesForPractitionerView(
  studioId: string,
  clientId: string,
): Promise<PortalMessageForPractitioner[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_portal_messages")
    .select(
      "id, subject, body, status, published_at, client_reviewed_at, notification_email_sent_at, notification_email_error, archived_at, created_by_practitioner_id",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("published_at", { ascending: false });
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_messages_for_practitioner_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []) as PortalMessageForPractitioner[];
}
