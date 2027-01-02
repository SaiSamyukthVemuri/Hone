import { localTimeString12h } from "@/lib/booking/tz";
import { clientPreheader, studioPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { withReference } from "@/lib/email/subject-reference";
import { escapeHtml } from "@/lib/email/escape-html";
import { PORTAL_SIGN_IN_LINK_TTL } from "@/lib/email/templates/portal-magic-link";

function dayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

function rangeLabel(start: Date, end: Date, tz: string): string {
  return `${localTimeString12h(start, tz)} to ${localTimeString12h(end, tz)}`;
}

type ConfirmationToClient = {
  clientName: string;
  studioName: string;
  studioAddress: string | null;
  studioEmail: string;
  practitionerName: string | null;
  serviceName: string;
  durationMinutes: number;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  cancellationUrl: string | null;
  rescheduleUrl: string | null;
  intakeUrl: string | null;
  portalLoginUrl?: string | null;
  // Constraint: set only when this address already belongs to a client; signing in links the visit.
  returningClientMatch?: boolean;
  preCareInstructions: string | null;
  treatmentTimeLine: string | null;
  bookingReference: string;
};

export function buildClientConfirmationEmail(p: ConfirmationToClient): {
  subject: string;
  html: string;
  text: string;
} {
  const dayStr = dayLabel(p.startsAt, p.timezone);
  const timeStr = rangeLabel(p.startsAt, p.endsAt, p.timezone);
  const ref = p.bookingReference.trim();
  const subject = withReference(`Your appointment with ${p.studioName} is confirmed`, ref);
  const safeStudio = escapeHtml(p.studioName);
  const safeService = escapeHtml(p.serviceName);
  const safePract = p.practitionerName ? escapeHtml(p.practitionerName) : null;
  const safeAddress = p.studioAddress ? escapeHtml(p.studioAddress) : null;
  const hasManageLinks = Boolean(p.rescheduleUrl || p.cancellationUrl);
  const lead = hasManageLinks
    ? `Thank you for booking with ${p.studioName}. Your appointment details, and the links to manage your booking, are below.`
    : `Thank you for booking with ${p.studioName}. Your appointment details are below.`;
  const contactLine = `To change or cancel this appointment, please contact ${p.studioName} directly.`;
  const portal = p.portalLoginUrl
    ? {
        url: p.portalLoginUrl,
        lead: p.returningClientMatch
          ? `Already a client of ${p.studioName}? Sign in to your client portal with this email and this visit moves to your account.`
          : "View your forms, appointments, and care instructions in your secure client portal.",
        button: p.returningClientMatch ? "Sign in to your client portal" : "Open your client portal",
        access: `To sign in, enter the email address this message was sent to. We will send you a secure one-time link that expires in ${PORTAL_SIGN_IN_LINK_TTL}.`,
      }
    : null;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          Your appointment is confirmed.
        </td></tr>
        <tr><td style="padding-bottom:20px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          ${escapeHtml(lead)}
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          You're booked for <strong>${safeService}</strong>${safePract ? ` with ${safePract}` : ""} at <strong>${safeStudio}</strong>.
        </td></tr>
        <tr><td style="padding-bottom:24px; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA; padding-top:24px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.8;">
          <strong>${escapeHtml(dayStr)}</strong><br/>
          ${escapeHtml(timeStr)} (${escapeHtml(p.timezone)})<br/>
          Duration: ${p.durationMinutes} minutes
          ${safeAddress ? `<br/><br/>${safeAddress}` : ""}
          ${p.treatmentTimeLine ? `<br/><br/><span style="font-family:Georgia, serif; font-style:italic; color:#6B6B6B;">${escapeHtml(p.treatmentTimeLine)}</span>` : ""}
        </td></tr>
        ${
          portal
            ? `<tr><td style="padding:24px 0 8px 0; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
                ${escapeHtml(portal.lead)}
              </td></tr>
              <tr><td style="padding-bottom:8px;">
                <a href="${portal.url}" style="display:inline-block; padding:12px 20px; border:1px solid #0A0A0A; ${p.intakeUrl ? "color:#0A0A0A;" : "background:#0A0A0A; color:#FFFFFF;"} font-family:-apple-system, system-ui, sans-serif; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px;">
                  ${portal.button}
                </a>
              </td></tr>
              <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.6; color:#6B6B6B;">
                ${escapeHtml(portal.access)}
              </td></tr>`
            : ""
        }
        ${
          p.preCareInstructions
            ? `<tr><td style="padding:24px 0 20px 0;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F1EA; border-left:3px solid #C9C4B6;">
                  <tr><td style="padding:16px 20px;">
                    <p style="margin:0 0 8px 0; font-family:-apple-system, system-ui, sans-serif; font-size:11px; font-weight:600; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">Before your appointment</p>
                    <p style="margin:0; font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.6; white-space:pre-wrap;">${escapeHtml(p.preCareInstructions)}</p>
                  </td></tr>
                </table>
              </td></tr>`
            : ""
        }
        ${
          p.intakeUrl
            ? `<tr><td style="padding:20px 0 8px 0; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
                Before your appointment, please complete your health intake form:
              </td></tr>
              <tr><td style="padding-bottom:8px;">
                <a href="${p.intakeUrl}" style="display:inline-block; padding:12px 20px; background:#0A0A0A; color:#FFFFFF; font-family:-apple-system, system-ui, sans-serif; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px;">
                  Complete intake form
                </a>
              </td></tr>
              <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.6; color:#6B6B6B;">
                This takes about 7 to 10 minutes. Your electrologist will review it before your appointment.
              </td></tr>`
            : ""
        }
        ${
          hasManageLinks
            ? `<tr><td style="padding-bottom:32px;">
          ${
            p.rescheduleUrl
              ? `<a href="${p.rescheduleUrl}" style="display:inline-block; padding:12px 20px; margin-right:12px; background:#0A0A0A; color:#FFFFFF; font-family:-apple-system, system-ui, sans-serif; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px;">Reschedule</a>`
              : ""
          }
          ${
            p.cancellationUrl
              ? `<a href="${p.cancellationUrl}" style="font-family:-apple-system, system-ui, sans-serif; font-size:13px; color:#0A0A0A; letter-spacing:0.1em; text-transform:uppercase;">
            Cancel
          </a>`
              : ""
          }
        </td></tr>`
            : `<tr><td style="padding-bottom:32px; font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.6;">
          ${escapeHtml(contactLine)}
        </td></tr>`
        }
        <tr><td style="padding-bottom:16px; font-family:-apple-system, system-ui, sans-serif; font-size:12px; color:#6B6B6B;">
          Booking reference: ${escapeHtml(ref)}
        </td></tr>
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          Hone &middot; Charting software for electrolysis and laser practitioners
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = `Your appointment is confirmed.

${lead}

${p.serviceName}${p.practitionerName ? ` with ${p.practitionerName}` : ""} at ${p.studioName}

${dayStr}
${timeStr} (${p.timezone})
Duration: ${p.durationMinutes} minutes
${p.studioAddress ? `\n${p.studioAddress}\n` : ""}
${p.treatmentTimeLine ? `${p.treatmentTimeLine}\n` : ""}${portal ? `\n${portal.lead.replace(/\.$/, ":")}\n${portal.url}\n${portal.access}\n` : ""}
${p.preCareInstructions ? `\nBefore your appointment:\n${p.preCareInstructions}\n` : ""}
${p.intakeUrl ? `\nBefore your appointment, please complete your health intake form (about 7 to 10 minutes):\n${p.intakeUrl}\n` : ""}
${p.rescheduleUrl ? `Reschedule: ${p.rescheduleUrl}\n` : ""}
${p.cancellationUrl ? `Need to cancel? ${p.cancellationUrl}\n` : ""}${hasManageLinks ? "" : `${contactLine}\n`}
Booking reference: ${ref}

Hone. Charting software for electrolysis and laser practitioners.
hone.care
`;

  return {
    subject,
    html: withPreheader(html, clientPreheader(p.studioName)),
    text: withTextPreheader(text, clientPreheader(p.studioName)),
  };
}

type NotifyPractitioner = {
  practitionerName: string;
  clientName: string;
  clientEmail: string;
  clientPhone: string | null;
  studioName: string;
  serviceName: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  notes: string | null;
  appointmentUrl: string;
  referralSourceLabel: string | null;
  bookingReference: string;
};

export function buildPractitionerNotificationEmail(p: NotifyPractitioner): {
  subject: string;
  html: string;
  text: string;
} {
  const dayStr = dayLabel(p.startsAt, p.timezone);
  const timeStr = rangeLabel(p.startsAt, p.endsAt, p.timezone);
  const ref = p.bookingReference.trim();
  const subject = withReference(`New booking at ${p.studioName}`, ref);
  const safeClient = escapeHtml(p.clientName);
  const safeService = escapeHtml(p.serviceName);
  const safePract = escapeHtml(p.practitionerName);
  const safeStudio = escapeHtml(p.studioName);
  const lead = `A client booked an appointment at ${p.studioName} through Hone. The booking details are below.`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:24px; letter-spacing:-0.02em; line-height:1.2;">
          New booking at ${safeStudio}.
        </td></tr>
        <tr><td style="padding-bottom:20px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
          ${safePract},
        </td></tr>
        <tr><td style="padding-bottom:20px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
          ${escapeHtml(lead)}
        </td></tr>
        <tr><td style="padding-bottom:24px; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA; padding-top:24px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.8;">
          <strong>${safeClient}</strong><br/>
          ${escapeHtml(p.clientEmail)}${p.clientPhone ? ` &middot; ${escapeHtml(p.clientPhone)}` : ""}<br/><br/>
          ${safeService}<br/>
          <strong>${escapeHtml(dayStr)}</strong><br/>
          ${escapeHtml(timeStr)} (${escapeHtml(p.timezone)})
          ${p.notes ? `<br/><br/>Notes: ${escapeHtml(p.notes)}` : ""}
          ${p.referralSourceLabel ? `<br/><br/>How they heard about us: ${escapeHtml(p.referralSourceLabel)}` : ""}
        </td></tr>
        <tr><td style="padding-top:24px;">
          <a href="${p.appointmentUrl}" style="font-family:-apple-system, system-ui, sans-serif; font-size:13px; color:#0A0A0A; letter-spacing:0.1em; text-transform:uppercase;">
            Open in Hone
          </a>
        </td></tr>
        <tr><td style="padding-top:16px; font-family:-apple-system, system-ui, sans-serif; font-size:12px; color:#6B6B6B;">
          Booking reference: ${escapeHtml(ref)}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = `New booking at ${p.studioName}.

${lead}

${p.clientName}
${p.clientEmail}${p.clientPhone ? `, ${p.clientPhone}` : ""}

${p.serviceName}
${dayStr}
${timeStr} (${p.timezone})
${p.notes ? `\nNotes: ${p.notes}\n` : ""}
${p.referralSourceLabel ? `How they heard about us: ${p.referralSourceLabel}\n` : ""}
Open in Hone: ${p.appointmentUrl}
Booking reference: ${ref}
`;

  return {
    subject,
    html: withPreheader(html, studioPreheader(p.studioName)),
    text: withTextPreheader(text, studioPreheader(p.studioName)),
  };
}

export type CancellationActorRole = "client" | "practitioner" | "owner" | "system";

export function cancellationActorRoleLabel(role: CancellationActorRole): string {
  switch (role) {
    case "client":
      return "Client";
    case "practitioner":
      return "Practitioner";
    case "owner":
      return "Studio owner";
    case "system":
      return "System";
  }
}

export function cancellationActorSummary(
  actorName: string | null | undefined,
  role: CancellationActorRole,
): string {
  const label = cancellationActorRoleLabel(role);
  const name = actorName?.trim();
  return name ? `${name} (${label})` : label;
}

type CancellationEmail = {
  recipientName: string;
  clientName: string | null;
  studioName: string;
  serviceName: string;
  durationMinutes: number;
  startsAt: Date;
  timezone: string;
  actorName: string | null;
  actorRole: CancellationActorRole;
  reason: string | null;
  isClient: boolean;
  rebookUrl?: string;
  bookingReference: string;
};

export function buildCancellationEmail(p: CancellationEmail): {
  subject: string;
  html: string;
  text: string;
} {
  const dayStr = dayLabel(p.startsAt, p.timezone);
  const timeStr = localTimeString12h(p.startsAt, p.timezone);
  const safeStudio = escapeHtml(p.studioName);
  const safeService = escapeHtml(p.serviceName);
  const ref = p.bookingReference.trim();

  const lead = p.isClient
    ? `${p.studioName} has an update about your appointment. The details are below.`
    : `An appointment at ${p.studioName} has changed. The details are below.`;
  const htmlShell = (bodyRowsHtml: string, ctaHtml: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:24px; letter-spacing:-0.02em; line-height:1.2;">
          Appointment cancelled.
        </td></tr>
        <tr><td style="padding-bottom:20px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
          ${escapeHtml(lead)}
        </td></tr>
        ${bodyRowsHtml}
        ${ctaHtml}
        <tr><td style="padding-top:16px; font-family:-apple-system, system-ui, sans-serif; font-size:12px; color:#6B6B6B;">
          Booking reference: ${escapeHtml(ref)}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  if (p.isClient) {
    const detail = `Your ${safeService} appointment at ${safeStudio} on <strong>${escapeHtml(dayStr)}</strong> at ${escapeHtml(timeStr)} has been cancelled${p.actorRole !== "client" ? " by the studio" : ""}.`;
    const bodyRowsHtml = `<tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;">
          ${detail}
          ${p.reason ? `<br/><br/>Reason: ${escapeHtml(p.reason)}` : ""}
        </td></tr>`;
    const ctaHtml = p.rebookUrl
      ? `<tr><td style="padding-bottom:32px;">
                <a href="${p.rebookUrl}" style="font-family:-apple-system, system-ui, sans-serif; font-size:13px; color:#0A0A0A; letter-spacing:0.1em; text-transform:uppercase;">
                  Book another appointment
                </a>
              </td></tr>`
      : "";
    const text = `${lead}

Your ${p.serviceName} appointment at ${p.studioName} on ${dayStr} at ${timeStr} has been cancelled${p.actorRole !== "client" ? " by the studio" : ""}.
${p.reason ? `\nReason: ${p.reason}` : ""}
${p.rebookUrl ? `\nBook another: ${p.rebookUrl}` : ""}
Booking reference: ${ref}
`;
    return {
      subject: withReference(`Appointment cancelled · ${p.studioName}`, ref),
      html: withPreheader(htmlShell(bodyRowsHtml, ctaHtml), clientPreheader(p.studioName)),
      text: withTextPreheader(text, clientPreheader(p.studioName)),
    };
  }

  const cancelledBy = cancellationActorSummary(p.actorName, p.actorRole);
  const subject = withReference(
    `Appointment cancelled by the ${cancellationActorRoleLabel(p.actorRole).toLowerCase()} · ${p.studioName}`,
    ref,
  );

  const rows: Array<[string, string]> = [];
  if (p.clientName && p.clientName.trim()) rows.push(["Client", p.clientName.trim()]);
  rows.push(["Cancelled by", cancelledBy]);
  rows.push(["Original time", `${dayStr} at ${timeStr}`]);
  rows.push(["Service", `${p.serviceName} (${p.durationMinutes} min)`]);
  rows.push([
    "Reason",
    p.reason && p.reason.trim() ? p.reason.trim() : "Not provided",
  ]);

  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 0; font-family:-apple-system, system-ui, sans-serif; font-size:15px; line-height:1.6;"><span style="color:#6B6B6B;">${escapeHtml(label)}:</span> <strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join("\n        ");
  const bodyRowsHtml = `<tr><td style="padding-bottom:8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${rowsHtml}
          </table>
        </td></tr>`;

  const text = `Appointment cancelled

${lead}

${rows.map(([label, value]) => `${label}: ${value}`).join("\n")}
Booking reference: ${ref}
`;

  return {
    subject,
    html: withPreheader(htmlShell(bodyRowsHtml, ""), studioPreheader(p.studioName)),
    text: withTextPreheader(text, studioPreheader(p.studioName)),
  };
}
