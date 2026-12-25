import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { claimEmailSendOutcome, logEmailFailure, recordEmailResult, sendBookingConfirmationToClient } from "@/lib/email/send-appointment";
import { generateIntakeLinkUrl, stampIntakeLinkIssued } from "@/lib/intake/queries";
import { channelMode } from "@/lib/messages/channel-mode";
import type { Appointment, Service, Studio } from "@/lib/types/database";

export type RefusedConfirmation = Appointment & {
  service: Pick<Service, "name" | "default_duration_minutes" | "pre_care_instructions"> | null;
  studio: Studio | null;
  client: { name: string; email: string | null; archived_at: string | null } | null;
  practitioner: { display_name: string | null; email: string | null } | null;
};

export async function emailRefusedConfirmation(admin: SupabaseClient, appt: RefusedConfirmation, appOrigin: string): Promise<"sent" | "failed" | "skipped" | "claim_unavailable"> {
  const { studio, client } = appt;
  if (!studio || !client?.email || client.archived_at || appt.status !== "confirmed" || Date.parse(appt.starts_at) <= Date.now()
    || channelMode(studio, "confirmation") !== "sms_email_fallback") return "skipped";
  const token = generateCancellationToken(appt.id, new Date(appt.starts_at));
  if (!token) return "skipped";
  // Constraint: read before the claim, so a failed read leaves the email to the next run.
  const { data: intake, error: intakeError } = await admin.from("client_intake_forms").select("id, status").eq("studio_id", studio.id).eq("client_id", appt.client_id)
    .is("deleted_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (intakeError) return "claim_unavailable";
  const intakeUrl = intake?.status === "in_progress" ? generateIntakeLinkUrl(intake.id as string, appOrigin) : null;
  const claim = await claimEmailSendOutcome(admin, appt.id, "confirmation");
  if (claim !== "claimed") return claim === "unavailable" ? "claim_unavailable" : "skipped";
  const result = await sendBookingConfirmationToClient({
    nameReader: admin, appointment: appt, service: appt.service, studio, practitionerDisplayName: clientFacingPractitionerName(appt.practitioner),
    clientName: client.name, clientEmail: client.email, cancellationUrl: `${appOrigin}/cancel/${token}`, rescheduleUrl: `${appOrigin}/reschedule/${token}`,
    intakeUrl, treatmentTimeLine: null, appBaseUrl: appOrigin,
  });
  await recordEmailResult(admin, appt.id, "confirmation", result.ok);
  if (result.ok) {
    if (intakeUrl && intake) await stampIntakeLinkIssued(admin, intake.id as string, { emailed: true });
    return "sent";
  }
  logEmailFailure({ appointmentId: appt.id, emailType: "confirmation", error: result.error, retryable: result.retryable, attemptNumber: (appt.confirmation_send_attempts ?? 0) + 1, studioId: studio.id });
  return "failed";
}
