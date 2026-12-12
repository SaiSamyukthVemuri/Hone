
import { sanitizeStudioDisplayName } from "@/lib/email/studio-identity";
import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { withReference } from "@/lib/email/subject-reference";
import { waitlistSmsReconsentEmailLine } from "@/lib/waitlist/sms-reconsent-copy";

export type WaitlistInvitationEmailInput = {
  studioName: string;
  invitationUrl: string;
  expiresAtLabel: string;
  invitationReference: string;
  textsReconsentUrl?: string | null;
};

export type WaitlistInvitationEmail = {
  subject: string;
  html: string;
  text: string;
};

export const WAITLIST_INVITATION_SUBJECT_UNIDENTIFIED = "Your invitation to book";

export function waitlistInvitationSubject(studioName: string): string {
  const studio = sanitizeStudioDisplayName(studioName) ?? "";
  return studio
    ? `Your invitation to book a consultation with ${studio}`
    : WAITLIST_INVITATION_SUBJECT_UNIDENTIFIED;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildWaitlistInvitationEmail(
  input: WaitlistInvitationEmailInput,
): WaitlistInvitationEmail {
  const url = input.invitationUrl;
  const studio = sanitizeStudioDisplayName(input.studioName) ?? "";
  const ttl = input.expiresAtLabel.trim() || "the time stated by the studio";
  const subject = withReference(waitlistInvitationSubject(studio), input.invitationReference);

  const heading = studio
    ? `${studio} has invited you to book.`
    : "A spot is available.";
  const lead = studio
    ? `A consultation opening is available at ${studio}. Choose a time that works for you.`
    : "A consultation opening is available, and you can choose a time that suits you. Opening the link will show you which studio is offering it.";
  const cta = studio ? "Choose a consultation time" : "See the opening";
  const footer = studio ? `${studio} via Hone` : "Hone";

  const text =
    `${heading}\n\n` +
    `${lead}\n\n` +
    `${url}\n\n` +
    `This invitation expires ${ttl}.\n\n` +
    `For your security, opening the link is not enough on its own. When you ` +
    `choose to book or decline, you will need to verify this email ` +
    `address.\n\n` +
    (input.textsReconsentUrl
      ? `${waitlistSmsReconsentEmailLine(studio || "the studio")}\n${input.textsReconsentUrl}\n\n`
      : "") +
    `If you no longer want to hear about openings, reply to this email and ask ` +
    `to be taken off the list.\n\n` +
    `${footer}\n`;

  const urlH = escapeHtml(url);
  const ttlH = escapeHtml(ttl);
  const headingH = escapeHtml(heading);
  const leadH = escapeHtml(lead);
  const ctaH = escapeHtml(cta);
  const footerH = escapeHtml(footer);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          ${headingH}
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          ${leadH}
        </td></tr>
        <tr><td style="padding:0 0 20px 0;">
          <a href="${urlH}" style="display:inline-block; padding:14px 24px; background:#0A0A0A; color:#FFFFFF; font-family:-apple-system, system-ui, sans-serif; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px; letter-spacing:0.02em;">
            ${ctaH}
          </a>
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.6; color:#6B6B6B; word-break:break-all;">
          Or paste this link into your browser:<br/>
          <a href="${urlH}" style="color:#6B6B6B; text-decoration:underline;">${urlH}</a>
        </td></tr>
        <tr><td style="padding:20px 0 0 0; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          This invitation expires ${ttlH}.
        </td></tr>
        <tr><td style="padding:12px 0 24px 0; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          For your security, opening the link is not enough on its own. When you choose to book or decline, you will need to verify this email address.
        </td></tr>
${
          input.textsReconsentUrl
            ? `        <tr><td style="padding:0 0 24px 0; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          ${escapeHtml(waitlistSmsReconsentEmailLine(studio || "the studio"))}
          <a href="${escapeHtml(input.textsReconsentUrl)}" style="color:#6B6B6B; text-decoration:underline; word-break:break-all;">${escapeHtml(input.textsReconsentUrl)}</a>
        </td></tr>
`
            : ""
        }        <tr><td style="padding:0 0 24px 0; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          If you no longer want to hear about openings, reply to this email and ask to be taken off the list.
        </td></tr>
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          ${footerH}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const preheader = clientPreheader(studio);
  return {
    subject,
    html: withPreheader(html, preheader),
    text: withTextPreheader(text, preheader),
  };
}
