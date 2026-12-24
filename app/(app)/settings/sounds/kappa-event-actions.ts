"use server";

import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { SOUND_EVENTS } from "@/lib/sounds/registry";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const TYPES = {
  new_booking: "new_booking",
  appointment_rescheduled: "appointment_rescheduled",
  appointment_cancelled: "appointment_cancelled",
  waitlist_activity: "waitlist_offer_declined",
  notification: "intake_submitted",
} as const;

export async function sendTestNotificationAction(event: string): Promise<{ ok: boolean }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  // Security: synthetic Kappa only, and only to the owner who pressed it.
  if (!onSyntheticKappa() || practitioner.role !== "owner" || !Object.hasOwn(TYPES, event)) return { ok: false };
  const id = event as keyof typeof TYPES;
  await recordPractitionerNotificationAndWait({
    studioId: studio.id,
    practitionerId: practitioner.id,
    eventType: TYPES[id],
    title: `Test: ${SOUND_EVENTS[id].label}`,
    body: "A test on the synthetic studio. Nothing was booked or sent.",
    appointmentId: null,
    clientId: null,
    href: null,
  });
  return { ok: true };
}
