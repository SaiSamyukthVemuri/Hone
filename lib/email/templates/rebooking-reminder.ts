import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { escapeHtml } from "@/lib/email/escape-html";

// Constraint: the whole input is the studio name and two links, so no treatment detail can reach the client.
export type RebookingReminderProps = {
  studioName: string;
  bookingUrl: string | null;
  optOutUrl: string;
};

export const REBOOKING_REMINDER_HEADLINE = "Time to book your next visit";

export function buildRebookingReminderEmail(p: RebookingReminderProps): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `${REBOOKING_REMINDER_HEADLINE} at ${p.studioName}`;
  const safeStudio = escapeHtml(p.studioName);
  const lead = p.bookingUrl
    ? `It has been a while since your last visit to ${p.studioName}. When you are ready, you can choose a time online.`
    : `It has been a while since your last visit to ${p.studioName}. When you are ready, contact ${p.studioName} to book your next visit.`;
  const optOutLine = `You are receiving this because you have visited ${p.studioName}. To stop these reminders, use this link:`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          ${escapeHtml(REBOOKING_REMINDER_HEADLINE)}
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          ${escapeHtml(lead)}
        </td></tr>
        ${p.bookingUrl ? `<tr><td style="padding-bottom:32px;">
          <a href="${escapeHtml(p.bookingUrl)}" style="display:inline-block; padding:12px 20px; background:#0A0A0A; color:#FFFFFF; font-family:-apple-system, system-ui, sans-serif; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px;">Book your next visit</a>
        </td></tr>` : ""}
        <tr><td style="padding-bottom:16px; font-family:-apple-system, system-ui, sans-serif; font-size:12px; line-height:1.6; color:#6B6B6B;">
          ${escapeHtml(optOutLine)} <a href="${escapeHtml(p.optOutUrl)}" style="color:#6B6B6B;">stop rebooking reminders</a>.
        </td></tr>
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          ${safeStudio} via Hone
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = `${REBOOKING_REMINDER_HEADLINE}

${lead}
${p.bookingUrl ? `\nBook your next visit: ${p.bookingUrl}\n` : ""}
${optOutLine}
${p.optOutUrl}

${p.studioName} via Hone
`;

  return {
    subject,
    html: withPreheader(html, clientPreheader(p.studioName)),
    text: withTextPreheader(text, clientPreheader(p.studioName)),
  };
}
