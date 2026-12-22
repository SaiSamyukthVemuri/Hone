import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { resolveStudioSmsSender } from "./studio-sender";
import { TEXTING_HREF } from "./texting-overview";

export async function notifyTextingReady(input: { admin: SupabaseClient; studioId: string; approvalId: string }): Promise<"told" | "not_sending_yet"> {
  const sender = await resolveStudioSmsSender(input.admin, input.studioId).catch(() => null);
  // Constraint: an approval the send path refuses, such as a paused studio, is never announced as ready.
  if (sender && !sender.ok && sender.reason === "no_active_sender") return "not_sending_yet";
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
  return "told";
}

export async function notifyTextingNeedsChanges(input: { studioId: string; decisionId: string }): Promise<void> {
  await recordPractitionerNotificationAndWait({
    studioId: input.studioId,
    practitionerId: null,
    eventType: "texting_needs_changes",
    title: "Texting needs changes",
    body: "See what to change before your clients can get texts.",
    appointmentId: null,
    clientId: null,
    href: TEXTING_HREF,
    dedupeKey: `texting_needs_changes:${input.decisionId}`,
  });
}
