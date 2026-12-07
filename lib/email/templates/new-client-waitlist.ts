
import { clientPreheader, studioPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { withReference } from "@/lib/email/subject-reference";
import { waitlistSmsReconsentEmailLine } from "@/lib/waitlist/sms-reconsent-copy";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const WAITLIST_SUBJECT_PREFIX = "[HONE WAITLIST]";

const SANS = "-apple-system, system-ui, sans-serif";


const SHELL_OPEN = (subject: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>`;

const SHELL_CLOSE = (footer: string) => `
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          ${footer}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

const headline = (text: string) => `
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          ${text}
        </td></tr>`;

export function buildNewClientWaitlistStudioEmail(p: {
  studioName: string;
  name: string;
  email: string;
  phone: string | null;
  joinReference: string | null;
}): { subject: string; html: string; text: string } {
  const base = `${WAITLIST_SUBJECT_PREFIX} New client · ${p.studioName}`;
  const subject = p.joinReference ? withReference(base, p.joinReference) : base;
  const phoneLine = p.phone ?? "Not provided";

  const lead = `A new client joined the waitlist at ${p.studioName}. Their details are below.`;
  const text = [
    "New-client waitlist request",
    "",
    lead,
    "",
    `Name: ${p.name}`,
    `Email: ${p.email}`,
    `Phone: ${phoneLine}`,
    "",
    "This is a waitlist request only.",
    "No appointment has been created.",
  ].join("\n");

  const nameH = escapeHtml(p.name);
  const emailH = escapeHtml(p.email);
  const phoneH = escapeHtml(phoneLine);

  const html =
    SHELL_OPEN(subject) +
    headline("New-client waitlist request.") +
    `
        <tr><td style="padding-bottom:24px; font-family:${SANS}; font-size:16px; line-height:1.6;">
          ${escapeHtml(lead)}
        </td></tr>
        <tr><td style="padding:24px 0; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA; font-family:${SANS}; font-size:15px; line-height:1.8;">
          <strong>${nameH}</strong><br/>
          ${emailH}<br/>
          ${phoneH}
        </td></tr>
        <tr><td style="padding:24px 0 0 0; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">
          This is a waitlist request only.<br/>
          No appointment has been created.
        </td></tr>` +
    SHELL_CLOSE("Hone");

  const preheader = studioPreheader(p.studioName);
  return {
    subject,
    html: withPreheader(html, preheader),
    text: withTextPreheader(text, preheader),
  };
}

export function buildNewClientWaitlistClientEmail(p: {
  studioName: string;
  name: string;
  joinReference: string | null;
  textsReconsentUrl?: string | null;
}): { subject: string; html: string; text: string } {
  const base = `You're on the waitlist · ${p.studioName}`;
  const subject = p.joinReference ? withReference(base, p.joinReference) : base;

  const text = [
    "You're on the waitlist.",
    "",
    `You're on the new-client waitlist for ${p.studioName}.`,
    "",
    "WHAT HAPPENS NEXT",
    "We'll contact you when consultation and treatment availability can be offered.",
    "",
    "No appointment has been booked.",
    "No appointment time has been reserved.",
    "",
    "You don't need to submit the waitlist form again.",
    "",
    ...(p.textsReconsentUrl ? [waitlistSmsReconsentEmailLine(p.studioName), p.textsReconsentUrl, ""] : []),
    `${p.studioName} via Hone`,
  ].join("\n");

  const studioH = escapeHtml(p.studioName);

  const html =
    SHELL_OPEN(subject) +
    headline("You&rsquo;re on the waitlist.") +
    `
        <tr><td style="padding-bottom:24px; font-family:${SANS}; font-size:16px; line-height:1.6;">
          You&rsquo;re on the new-client waitlist for <strong>${studioH}</strong>.
        </td></tr>
        <tr><td style="padding:24px 0; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA;">
          <p style="margin:0 0 8px 0; font-family:${SANS}; font-size:11px; font-weight:600; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">What happens next</p>
          <p style="margin:0; font-family:${SANS}; font-size:15px; line-height:1.6;">
            We&rsquo;ll contact you when consultation and treatment availability can be offered.
          </p>
        </td></tr>
        <tr><td style="padding:24px 0 0 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F1EA; border-left:3px solid #C9C4B6;">
            <tr><td style="padding:16px 20px; font-family:${SANS}; font-size:14px; line-height:1.7; color:#0A0A0A;">
              No appointment has been booked.<br/>
              No appointment time has been reserved.
            </td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:20px 0 24px 0; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">
          You don&rsquo;t need to submit the waitlist form again.
        </td></tr>` +
    (p.textsReconsentUrl
      ? `
        <tr><td style="padding:0 0 24px 0; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">
          ${escapeHtml(waitlistSmsReconsentEmailLine(p.studioName))}
          <a href="${escapeHtml(p.textsReconsentUrl)}" style="color:#6B6B6B; text-decoration:underline; word-break:break-all;">${escapeHtml(p.textsReconsentUrl)}</a>
        </td></tr>`
      : "") +
    SHELL_CLOSE(`${studioH} via Hone`);

  const preheader = clientPreheader(p.studioName);
  return {
    subject,
    html: withPreheader(html, preheader),
    text: withTextPreheader(text, preheader),
  };
}
