import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { escapeHtml } from "@/lib/email/escape-html";
import { withReference } from "@/lib/email/subject-reference";

export type CardDeclinedEmailInput = {
  studioName: string;
  clientName: string;
  chargeLabel: string;
  appointmentDateLabel: string | null;
  amountLabel: string;
  cardLabel: string | null;
  updateCardUrl: string | null;
  studioContactEmail: string | null;
  reference: string;
};

export type CardDeclinedEmail = { subject: string; html: string; text: string };

const SANS = "-apple-system, system-ui, sans-serif";

export function buildCardDeclinedEmail(input: CardDeclinedEmailInput): CardDeclinedEmail {
  const studio = input.studioName.trim() || "your studio";
  const name = input.clientName.trim();
  const subject = withReference("Your payment didn't go through", input.reference);
  const facts: Array<[string, string]> = [["For", input.chargeLabel]];
  if (input.appointmentDateLabel) facts.push(["Appointment", input.appointmentDateLabel]);
  facts.push(["Amount", input.amountLabel]);
  if (input.cardLabel) facts.push(["Card", input.cardLabel]);

  const contact = input.studioContactEmail?.trim() || null;
  const nextStep = input.updateCardUrl
    ? `Please update the card on file in your client portal so ${studio} can try again.`
    : contact
      ? `Please contact ${studio} at ${contact} to update your card.`
      : `Please contact ${studio} to update your card.`;

  const text =
    `${name ? `Hi ${name},\n\n` : ""}` +
    `${studio} tried to charge the card you have on file, and your bank declined it. Nothing was charged.\n\n` +
    facts.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${nextStep}\n` +
    (input.updateCardUrl ? `\nUpdate your card:\n${input.updateCardUrl}\n` : "") +
    (input.updateCardUrl && contact ? `\nQuestions? Reply to this email or contact ${contact}.\n` : "") +
    `\n${studio} via Hone\n`;

  const studioH = escapeHtml(studio);
  const rows = facts
    .map(([k, v]) =>
      `<tr><td style="padding:6px 16px 6px 0; font-family:${SANS}; font-size:13px; color:#6B6B6B; vertical-align:top;">${escapeHtml(k)}</td>` +
      `<td style="padding:6px 0; font-family:${SANS}; font-size:15px; color:#0A0A0A;">${escapeHtml(v)}</td></tr>`)
    .join("");
  const linkH = input.updateCardUrl ? escapeHtml(input.updateCardUrl) : null;
  const action = linkH
    ? `<tr><td style="padding:0 0 20px 0;">
          <a href="${linkH}" style="display:inline-block; padding:14px 24px; background:#0A0A0A; color:#FFFFFF; font-family:${SANS}; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px; letter-spacing:0.02em;">Update my card</a>
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:${SANS}; font-size:13px; line-height:1.6; color:#6B6B6B; word-break:break-all;">
          Or paste this link into your browser:<br/>
          <a href="${linkH}" style="color:#6B6B6B; text-decoration:underline;">${linkH}</a>
        </td></tr>`
    : "";
  const contactLine = contact && linkH
    ? `<tr><td style="padding:20px 0 24px 0; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">Questions? Reply to this email or contact ${escapeHtml(contact)}.</td></tr>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Your payment didn&#39;t go through</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">${studioH}</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">Your payment didn't go through.</td></tr>
        <tr><td style="padding-bottom:20px; font-family:${SANS}; font-size:16px; line-height:1.6;">
          ${name ? `Hi ${escapeHtml(name)},<br/><br/>` : ""}<strong>${studioH}</strong> tried to charge the card you have on file, and your bank declined it. Nothing was charged.
        </td></tr>
        <tr><td style="padding-bottom:20px;"><table role="presentation" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
        <tr><td style="padding-bottom:20px; font-family:${SANS}; font-size:16px; line-height:1.6;">${escapeHtml(nextStep)}</td></tr>
        ${action}
        ${contactLine}
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">${studioH} via Hone</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const pre = clientPreheader(studio);
  return { subject, html: withPreheader(html, pre), text: withTextPreheader(text, pre) };
}
