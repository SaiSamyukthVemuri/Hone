import { localTimeString12h } from "@/lib/booking/tz";
import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { withReference } from "@/lib/email/subject-reference";

export type IntakeReminderKind = "24h" | "2h";

export type IntakeSectionCopy = {
  heading: string;
  body: string;
};

export const INTAKE_SECTION_COPY: Readonly<
  Record<IntakeReminderKind, IntakeSectionCopy>
> = {
  "24h": {
    heading: "Please complete your intake form",
    body: "We still need your intake form before your appointment. Completing it ahead of time helps your practitioner prepare.",
  },
  "2h": {
    heading: "Quick reminder about your intake form",
    body: "If you haven't already, please complete your intake form before your appointment.",
  },
};

export const INTAKE_CTA_LABEL = "Complete intake form";

export const INTAKE_STANDALONE_SUBJECT: Readonly<
  Record<IntakeReminderKind, string>
> = {
  "24h": "Please complete your intake form",
  "2h": "A quick reminder about your intake form",
};

export const INTAKE_IGNORE_LINE =
  "If you've already completed it, you can ignore this message.";

export const INTAKE_STANDALONE_LEAD =
  "You can complete it with the secure link in this message, before your appointment.";

export const INTAKE_LINK_FALLBACK_LINE =
  "If the button does not work, copy and paste this link into your browser:";

export type IntakeReminderEmail = {
  subject: string;
  html: string;
  text: string;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function dayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

export function buildIntakeReminderEmail(p: {
  kind: IntakeReminderKind;
  studioName: string;
  intakeUrl: string;
  startsAt: Date;
  timezone: string;
  bookingReference: string;
}): IntakeReminderEmail {
  const studioName = p.studioName.trim() || "Your studio";
  const subject = withReference(INTAKE_STANDALONE_SUBJECT[p.kind], p.bookingReference);
  const { heading, body } = INTAKE_SECTION_COPY[p.kind];

  const dayStr = dayLabel(p.startsAt, p.timezone);
  const timeStr = localTimeString12h(p.startsAt, p.timezone);
  const whenLine = `Your appointment with ${studioName} is on ${dayStr} at ${timeStr}.`;

  const text = [
    heading,
    "",
    INTAKE_STANDALONE_LEAD,
    "",
    whenLine,
    "",
    body,
    "",
    `${INTAKE_CTA_LABEL}: ${p.intakeUrl}`,
    "",
    INTAKE_IGNORE_LINE,
    "",
    `Booking reference: ${p.bookingReference.trim()}`,
  ].join("\n");

  const html = `
<!DOCTYPE html>
<html>
  <body style="margin:0; padding:0; background:#FAFAFA; font-family:-apple-system, system-ui, sans-serif; color:#0A0A0A;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0" style="background:#FFFFFF; border:1px solid #E8E8E8; border-radius:12px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 16px 0; font-size:16px; font-weight:600; line-height:1.5;">
                  ${escapeHtml(heading)}
                </p>
                <p style="margin:0 0 16px 0; font-size:16px; line-height:1.6;">
                  ${escapeHtml(INTAKE_STANDALONE_LEAD)}
                </p>
                <p style="margin:0 0 16px 0; font-size:16px; line-height:1.6;">
                  ${escapeHtml(whenLine)}
                </p>
                <p style="margin:0 0 24px 0; font-size:15px; line-height:1.6; color:#3F3F3F;">
                  ${escapeHtml(body)}
                </p>
                <p style="margin:0 0 24px 0;">
                  <a href="${p.intakeUrl}" style="display:inline-block; padding:12px 20px; background:#0A0A0A; color:#FFFFFF; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px;">
                    ${escapeHtml(INTAKE_CTA_LABEL)}
                  </a>
                </p>
                <p style="margin:0 0 20px 0; font-size:13px; line-height:1.6; color:#6B6B6B;">
                  ${escapeHtml(INTAKE_LINK_FALLBACK_LINE)}<br />
                  <span style="word-break:break-all;">${escapeHtml(p.intakeUrl)}</span>
                </p>
                <p style="margin:0; font-size:13px; line-height:1.6; color:#6B6B6B;">
                  ${escapeHtml(INTAKE_IGNORE_LINE)}
                </p>
                <p style="margin:16px 0 0 0; font-size:12px; line-height:1.6; color:#6B6B6B;">
                  Booking reference: ${escapeHtml(p.bookingReference.trim())}
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return { subject, html: withPreheader(html, clientPreheader(null)), text: withTextPreheader(text, clientPreheader(null)) };
}
