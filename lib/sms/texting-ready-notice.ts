import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { resolveStudioSmsSender } from "./studio-sender";
import { TEXTING_HREF } from "./texting-overview";

export async function notifyTextingReady(input: { admin: SupabaseClient; studioId: string; approvalId: string }): Promise<void> {
  const sender = await resolveStudioSmsSender(input.admin, input.studioId).catch(() => null);
  // Constraint: an approval the send path refuses, such as a paused studio, is never announced as ready.
  if (sender && !sender.ok && sender.reason === "no_active_sender") return;
  await recordPractitionerNotificationAndWait({
    studioId: input.studioId,
    practitionerId: null,
    eventType: "texting_ready",
    title: "Texting is ready",
    body: "Choose which texts your clients get.",
    appointmentId: null,
    clientId: null,
    href: TEXTING_HREF,
    dedupeKey: `texting_ready:${input.approvalId}`,
  });
}
