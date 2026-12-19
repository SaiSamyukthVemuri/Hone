import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { escapeHtml } from "@/lib/email/escape-html";
import { withReference } from "@/lib/email/subject-reference";

export type ConsentRequestEmailInput = {
  studioName: string;
  forms: Array<{ title: string; updated: boolean }>;
  appointmentDateLabel: string | null;
  actionUrl: string;
  action: "intake" | "portal";
  studioContactEmail: string | null;
  reference: string;
};

export type ConsentRequestEmail = { subject: string; html: string; text: string };

const SANS = "-apple-system, system-ui, sans-serif";
const UPDATED = " (updated since you signed)";
const NOT_CONSENT = "Nothing is signed until you sign each form yourself.";

export function buildConsentRequestEmail(input: ConsentRequestEmailInput): ConsentRequestEmail {
  const studio = input.studioName.trim() || "your studio";
  const subject = withReference("Consent forms to sign", input.reference);
  const when = input.appointmentDateLabel ? `before your visit on ${input.appointmentDateLabel}` : "before your next visit";
  const intro = `${studio} asks you to read and sign ${input.forms.length === 1 ? "this form" : "these forms"} ${when}:`;
  const anyUpdated = input.forms.some((f) => f.updated);
  const updatedLine = anyUpdated
    ? `${studio} updated a form since you last signed it, so please read the new version and sign it again.`
    : null;
  const where = input.action === "intake"
    ? "The button opens your secure form."
    : "The button opens your client portal, where you can sign in and find your forms.";
  const contact = input.studioContactEmail?.trim() || null;

  const text =
    `${intro}\n\n` +
    input.forms.map((f) => `- ${f.title}${f.updated ? UPDATED : ""}`).join("\n") +
    "\n\n" +
    (updatedLine ? `${updatedLine}\n\n` : "") +
    `${where}\n\nSign my forms:\n${input.actionUrl}\n\n${NOT_CONSENT}\n` +
    (contact ? `\nQuestions? Reply to this email or contact ${contact}.\n` : "") +
    `\n${studio} via Hone\n`;

  const studioH = escapeHtml(studio);
  const linkH = escapeHtml(input.actionUrl);
  const items = input.forms
    .map((f) =>
      `<li style="padding:4px 0; font-family:${SANS}; font-size:15px; color:#0A0A0A;">${escapeHtml(f.title)}` +
      (f.updated ? `<span style="color:#6B6B6B;">${escapeHtml(UPDATED)}</span>` : "") +
      `</li>`)
    .join("");
  const para = (s: string) =>
    `<tr><td style="padding-bottom:20px; font-family:${SANS}; font-size:16px; line-height:1.6;">${escapeHtml(s)}</td></tr>`;
  const contactLine = contact
    ? `<tr><td style="padding:20px 0 24px 0; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">Questions? Reply to this email or contact ${escapeHtml(contact)}.</td></tr>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Consent forms to sign</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">${studioH}</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">Consent forms to sign.</td></tr>
        ${para(intro)}
        <tr><td style="padding-bottom:20px;"><ul style="margin:0; padding-left:20px;">${items}</ul></td></tr>
        ${updatedLine ? para(updatedLine) : ""}
        ${para(where)}
        <tr><td style="padding:0 0 20px 0;">
          <a href="${linkH}" style="display:inline-block; padding:14px 24px; background:#0A0A0A; color:#FFFFFF; font-family:${SANS}; font-size:14px; font-weight:500; text-decoration:none; border-radius:6px; letter-spacing:0.02em;">Sign my forms</a>
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:${SANS}; font-size:13px; line-height:1.6; color:#6B6B6B; word-break:break-all;">
          Or paste this link into your browser:<br/>
          <a href="${linkH}" style="color:#6B6B6B; text-decoration:underline;">${linkH}</a>
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:${SANS}; font-size:13px; line-height:1.6; color:#6B6B6B;">${escapeHtml(NOT_CONSENT)}</td></tr>
        ${contactLine}
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">${studioH} via Hone</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const pre = clientPreheader(studio);
  return { subject, html: withPreheader(html, pre), text: withTextPreheader(text, pre) };
}
