import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { clientCommunicationName } from "@/lib/clients/identity";
import { recordEmailAttempt, sendNoShowFollowupToClient } from "@/lib/email/send-appointment";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";
import { thrownErrorClass } from "@/lib/logging/error-class";
import type { Studio } from "@/lib/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

export type MissedEmailOutcome =
  | "sent"
  | "failed"
  | "skipped_flag"
  | "skipped_setting"
  | "skipped_not_no_show"
  | "skipped_already_sent"
  | "skipped_no_email"
  | "load_error"
  | "threw";

// Constraint: at most one missed-appointment email per appointment, ever; a re-mark after undo never resends.
// Security: the caller passes the service-role client it already holds; this module never creates one.
export function shouldSendMissedEmail(a: {
  flagOn: boolean;
  studioSetting: boolean | null | undefined;
  status: string | null | undefined;
  sentAt: string | null | undefined;
  clientEmail: string | null | undefined;
}): { ok: true } | { ok: false; reason: MissedEmailOutcome } {
  if (!a.flagOn) return { ok: false, reason: "skipped_flag" };
  if (a.studioSetting !== true) return { ok: false, reason: "skipped_setting" };
  if (a.status !== "no_show") return { ok: false, reason: "skipped_not_no_show" };
  if (a.sentAt) return { ok: false, reason: "skipped_already_sent" };
  if (!a.clientEmail?.trim()) return { ok: false, reason: "skipped_no_email" };
  return { ok: true };
}

function pickOne<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function logOutcome(appointmentId: string, outcome: MissedEmailOutcome): MissedEmailOutcome {
  console.log(JSON.stringify({ event: "missed_appointment_email", appointmentId, outcome, timestamp: new Date().toISOString() }));
  return outcome;
}

export async function sendMissedAppointmentEmailOnMark(
  admin: SupabaseClient,
  appointmentId: string,
  studioId: string,
  deps?: {
    env?: Record<string, string | undefined>;
    send?: typeof sendNoShowFollowupToClient;
    record?: typeof recordEmailAttempt;
    origin?: string;
  },
): Promise<MissedEmailOutcome> {
  const env = deps?.env ?? process.env;
  if (!noShowEmailFlagOn(env)) return logOutcome(appointmentId, "skipped_flag");
  try {
    const { data: appt, error } = await admin
      .from("appointments")
      .select("id, status, no_show_email_sent_at, starts_at, ends_at, duration_minutes, service:services(name), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name), client:clients(name, preferred_name, email), studio:studios(id, name, slug, timezone, owner_email, postcare_contact_email, address, address_visibility, send_no_show_followup, studio_managed_appointments, client_cancellation_enabled, client_reschedule_enabled, client_portal_enabled)")
      .eq("id", appointmentId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (error || !appt) return logOutcome(appointmentId, "load_error");
    const client = pickOne(appt.client as unknown as { name: string | null; preferred_name: string | null; email: string | null } | null);
    const studio = pickOne(appt.studio as unknown as Studio | null);
    if (!studio) return logOutcome(appointmentId, "load_error");

    const gate = shouldSendMissedEmail({
      flagOn: true,
      studioSetting: (studio as { send_no_show_followup?: boolean }).send_no_show_followup,
      status: appt.status as string,
      sentAt: appt.no_show_email_sent_at as string | null,
      clientEmail: client?.email,
    });
    if (!gate.ok) return logOutcome(appointmentId, gate.reason);

    const result = await (deps?.send ?? sendNoShowFollowupToClient)({
      appointmentId,
      clientName: client ? clientCommunicationName(client) : "",
      clientEmail: client!.email as string,
      studio,
      rebookUrl: `${deps?.origin ?? getRequiredAppOrigin()}/book/${studio.slug}`,
      appointment: appt.starts_at && appt.ends_at && studio.timezone
        ? {
            startsAt: new Date(appt.starts_at as string),
            endsAt: new Date(appt.ends_at as string),
            durationMinutes: Number(appt.duration_minutes),
            serviceName: pickOne(appt.service as unknown as { name: string | null } | null)?.name ?? null,
            practitionerName: clientFacingPractitionerName(pickOne(appt.practitioner as unknown as { display_name: string | null } | null)),
          }
        : null,
    });
    await (deps?.record ?? recordEmailAttempt)(admin, appointmentId, "no_show", result.ok);
    return logOutcome(appointmentId, result.ok ? "sent" : "failed");
  } catch (err) {
    console.error(JSON.stringify({ event: "missed_appointment_email_threw", appointmentId, errorClass: thrownErrorClass(err), timestamp: new Date().toISOString() }));
    return "threw";
  }
}
