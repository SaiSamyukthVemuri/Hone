import "server-only";
import { clientDeliveryEmail } from "@/lib/clients/delivery-email";
import { CLIENT_FACING_PRACTITIONER_FALLBACK, clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmailSafely } from "./send-appointment";
import { resolveReplyTo, studioClientContactEmail } from "@/lib/email/studio-identity";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { clientManagePageAllowed } from "@/lib/booking/client-self-service-policy";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { localLongDate, formatTimeForStudio } from "@/lib/booking/tz";
import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { emailBookingReference } from "@/lib/email/booking-reference";
import { withReference } from "@/lib/email/subject-reference";
import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { resolveClientEmail } from "@/lib/email/render/send-resolver";
import { clientEmailData } from "@/lib/email/render/send-data";
import { clientCommunicationName } from "@/lib/clients/identity";
import { readWithOptionalColumn } from "@/lib/db/missing-column";

export type MoveNotificationStatus = "sent" | "skipped" | "degraded";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

async function safeMoveAlert(studioId: string, appointmentId: string, category: string): Promise<void> {
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "warning",
      event: "appointment_move_notification_failed",
      message: "Appointment moved but the client update notification could not be delivered.",
      studioId,
      appointmentId,
      route: "lib/email/notify-appointment-moved",
      safeDetails: { channel: "email", reason: category },
    });
  } catch {
  }
}

export type MoveNotificationKind = "moved" | "reassigned" | "moved_and_reassigned" | "updated";

export function buildAppointmentMovedEmail(p: {
  kind: MoveNotificationKind;
  studioName: string;
  studioAddress?: string | null;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  practitionerName: string | null;
  manageUrl: string | null;
  rescheduleUrl: string | null;
  bookingReference: string;
  durationMinutes?: number | null;
  otherChanges?: boolean;
}): { subject: string; html: string; text: string } {
  const { kind, studioName, serviceName, practitionerName, manageUrl, rescheduleUrl } = p;
  const dateStr = localLongDate(p.startsAt, p.timezone);
  const timeStr = formatTimeForStudio(p.startsAt, p.timezone, "12h");
  let subject: string;
  let headline: string;
  let bodyHtml: string;
  let bodyText: string;
  if (kind === "reassigned") {
    const who = practitionerName ? `<strong>${esc(practitionerName)}</strong>` : "a different practitioner";
    const whoText = practitionerName ? practitionerName : "a different practitioner";
    subject = `Your appointment with ${studioName} has been updated`;
    headline = "Your appointment has a new practitioner.";
    bodyHtml = `Your <strong>${esc(serviceName)}</strong> appointment at <strong>${esc(studioName)}</strong> on <strong>${esc(dateStr)} at ${esc(timeStr)}</strong> will now be with ${who}. The time is unchanged.`;
    bodyText = `Your ${serviceName} appointment at ${studioName} on ${dateStr} at ${timeStr} will now be with ${whoText}. The time is unchanged.`;
  } else if (kind === "moved_and_reassigned") {
    const who = practitionerName ? ` with <strong>${esc(practitionerName)}</strong>` : "";
    const whoText = practitionerName ? ` with ${practitionerName}` : "";
    subject = `Your appointment with ${studioName} has been updated`;
    headline = "Your appointment time and practitioner have changed.";
    bodyHtml = `Your <strong>${esc(serviceName)}</strong> appointment at <strong>${esc(studioName)}</strong> has been moved to <strong>${esc(dateStr)} at ${esc(timeStr)}</strong>${who}.`;
    bodyText = `Your ${serviceName} appointment at ${studioName} has been moved to ${dateStr} at ${timeStr}${whoText}.`;
  } else if (kind === "updated") {
    const who = practitionerName ? ` with <strong>${esc(practitionerName)}</strong>` : "";
    const whoText = practitionerName ? ` with ${practitionerName}` : "";
    const length = p.durationMinutes ? ` It lasts ${p.durationMinutes} minutes.` : "";
    subject = `Your appointment with ${studioName} has been updated`;
    headline = "Your appointment has been updated.";
    bodyHtml = `Your appointment at <strong>${esc(studioName)}</strong> is now <strong>${esc(serviceName)}</strong> on <strong>${esc(dateStr)} at ${esc(timeStr)}</strong>${who}.${esc(length)}`;
    bodyText = `Your appointment at ${studioName} is now ${serviceName} on ${dateStr} at ${timeStr}${whoText}.${length}`;
  } else {
    subject = `Your appointment with ${studioName} has been updated`;
    headline = "Your appointment time has changed.";
    const same = p.otherChanges ? "" : " Everything else stays the same.";
    bodyHtml = `Your <strong>${esc(serviceName)}</strong> appointment at <strong>${esc(studioName)}</strong> has been moved to <strong>${esc(dateStr)} at ${esc(timeStr)}</strong>.${same}`;
    bodyText = `Your ${serviceName} appointment at ${studioName} has been moved to ${dateStr} at ${timeStr}.${same}`;
  }
  subject = withReference(subject, p.bookingReference);
  const studioAddress = p.studioAddress?.trim() || null;
  if (studioAddress) {
    bodyHtml += `<br/><br/>${esc(studioAddress)}`;
    bodyText += `\n\n${studioAddress}`;
  }

  const lead = `${studioName} has updated your appointment. The details are below.`;
  const changeHtml =
    manageUrl && rescheduleUrl
      ? `Need to make a change? <a href="${esc(rescheduleUrl)}">Reschedule</a> or <a href="${esc(manageUrl)}">manage your appointment</a>.`
      : manageUrl
        ? `Need to make a change? <a href="${esc(manageUrl)}">Manage your appointment</a>.`
        : `Need to make a change? Please contact ${esc(studioName)} directly.`;
  const changeText =
    manageUrl && rescheduleUrl
      ? `Manage or reschedule: ${manageUrl}`
      : manageUrl
        ? `Manage your appointment: ${manageUrl}`
        : `Need to make a change? Please contact ${studioName} directly.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#FAFAF7;color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7;padding:40px 20px;"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
    <tr><td style="padding-bottom:24px;font-family:Georgia,serif;font-weight:700;font-size:18px;">Hone</td></tr>
    <tr><td style="padding-bottom:16px;font-family:Georgia,serif;font-weight:700;font-size:28px;line-height:1.15;">${esc(headline)}</td></tr>
    <tr><td style="padding-bottom:20px;font-family:-apple-system,system-ui,sans-serif;font-size:16px;line-height:1.6;">${esc(lead)}</td></tr>
    <tr><td style="padding-bottom:24px;font-family:-apple-system,system-ui,sans-serif;font-size:16px;line-height:1.6;">
      ${bodyHtml}</td></tr>
    <tr><td style="padding-bottom:16px;font-family:-apple-system,system-ui,sans-serif;font-size:16px;line-height:1.6;">
      ${changeHtml}</td></tr>
  </table>
  </td></tr></table>
</body></html>`;
  return {
    subject,
    html: withPreheader(html, clientPreheader(studioName)),
    text: withTextPreheader(
      `${lead}\n\n${bodyText}\n\nBooking reference: ${p.bookingReference.trim()}\n${changeText}\n`,
      clientPreheader(studioName),
    ),
  };
}

export async function notifyAppointmentMoved(
  admin: SupabaseClient,
  input: {
    appointmentId: string;
    studioId: string;
    appOrigin: string;
    resultKind?: MoveNotificationKind;
    otherChanges?: boolean;
    previousStartsAt?: string | null;
  },
): Promise<MoveNotificationStatus> {
  try {
    const { data, error } = await readWithOptionalColumn("address_visibility", (include) => {
      const columns: string = `id, starts_at, ends_at, duration_minutes, client:clients(name, preferred_name, email, pending_email), service:services(name), studio:studios(name, timezone, address, ${include ? "address_visibility, " : ""}owner_email, postcare_contact_email), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name)`;
      return admin.from("appointments").select(columns).eq("id", input.appointmentId).eq("studio_id", input.studioId).maybeSingle();
    });
    if (error || !data) return "degraded";
    const row = data as unknown as {
      id: string;
      starts_at: string;
      ends_at?: string | null;
      duration_minutes?: number | null;
      client: { name: string | null; preferred_name?: string | null; email: string | null; pending_email?: string | null } | null;
      service: { name: string | null } | null;
      studio: {
        name: string | null;
        timezone: string | null;
        address: string | null;
        address_visibility?: unknown;
        owner_email: string | null;
        postcare_contact_email: string | null;
      } | null;
      practitioner: { display_name: string | null } | null;
    };

    const email = clientDeliveryEmail(row.client);
    if (!email) return "skipped";

    const tz = row.studio?.timezone ?? "America/Toronto";
    const start = new Date(row.starts_at);
    const serviceName = row.service?.name ?? "your appointment";
    const studioName = row.studio?.name ?? "the studio";
    const practitionerName = clientFacingPractitionerName(row.practitioner);

    const token = generateCancellationToken(row.id, start);
    const policyRead = await loadClientSelfServicePolicy(admin, input.studioId);
    const policy = policyRead.ok ? policyRead.policy : null;
    const manageUrl =
      policy && clientManagePageAllowed(policy) ? `${input.appOrigin}/manage/${token}` : null;
    const rescheduleUrl = policy?.reschedule ? `${input.appOrigin}/reschedule/${token}` : null;

    const kind = input.resultKind ?? "moved";
    const bookingReference = emailBookingReference(row.id);
    const fallbackEmail = buildAppointmentMovedEmail({
      kind,
      studioName,
      studioAddress: row.studio ? appointmentEmailAddress(row.studio) : null,
      serviceName,
      startsAt: start,
      timezone: tz,
      practitionerName,
      manageUrl,
      rescheduleUrl,
      bookingReference,
      durationMinutes: row.duration_minutes ?? null,
      otherChanges: input.otherChanges === true,
    });
    const studioAddress = row.studio ? appointmentEmailAddress(row.studio) : null;
    const namedPractitioner = practitionerName === CLIENT_FACING_PRACTITIONER_FALLBACK ? null : practitionerName;
    const designed = kind === "moved" || (kind === "moved_and_reassigned" && namedPractitioner)
      ? await resolveClientEmail({
          studioId: input.studioId,
          templateKey: "appointment_rescheduled",
          fallback: fallbackEmail,
          subjectReference: bookingReference,
          data: () => clientEmailData({
            studio: { name: studioName, timezone: tz, address: studioAddress, owner_email: row.studio?.owner_email ?? null, postcare_contact_email: row.studio?.postcare_contact_email ?? null },
            clientName: row.client ? clientCommunicationName(row.client) : null,
            appointment: {
              startsAt: start,
              endsAt: row.ends_at ? new Date(row.ends_at) : start,
              durationMinutes: row.duration_minutes ?? 0,
              serviceName: row.service?.name ?? null,
              practitionerName,
            },
            bookingReference,
            change: { previousStartsAt: input.previousStartsAt ? new Date(input.previousStartsAt) : null, cancelledBy: null },
            actions: { manage: manageUrl, reschedule: rescheduleUrl },
            addToCalendar: true,
          }),
        })
      : fallbackEmail;
    // Constraint: a design that does not name the new practitioner cannot announce the change.
    const { subject, html: htmlWithPreheader, text } =
      kind === "moved" || designed.text.includes(`with ${namedPractitioner}`) ? designed : fallbackEmail;

    const res = await sendEmailSafely({
      studioIdentity: {
        displayName: row.studio?.name ?? null,
        replyTo: resolveReplyTo(
          studioClientContactEmail({
            postcare_contact_email: row.studio?.postcare_contact_email ?? null,
            owner_email: row.studio?.owner_email ?? null,
          }),
        ),
      },
      to: email,
      subject,
      html: htmlWithPreheader,
      text,
    });
    if (res.ok) return "sent";
    await safeMoveAlert(input.studioId, input.appointmentId, res.retryable ? "provider_retryable" : "provider_permanent");
    return "degraded";
  } catch (e) {
    await safeMoveAlert(input.studioId, input.appointmentId, e instanceof Error ? e.name : "unknown");
    return "degraded";
  }
}
