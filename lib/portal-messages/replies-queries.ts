import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { ClientPortalMessageReply } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export type PortalMessageReplyForPractitioner = Pick<
  ClientPortalMessageReply,
  | "id"
  | "message_id"
  | "body"
  | "created_at"
  | "practitioner_seen_at"
  | "notification_email_sent_at"
  | "notification_email_error"
  | "archived_at"
>;

export async function getPortalMessageRepliesForPractitionerView(
  studioId: string,
  clientId: string,
): Promise<PortalMessageReplyForPractitioner[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_portal_message_replies")
    .select(
      "id, message_id, body, created_at, practitioner_seen_at, notification_email_sent_at, notification_email_error, archived_at",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("created_at", { ascending: true });
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_message_replies_for_practitioner_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []) as PortalMessageReplyForPractitioner[];
}
