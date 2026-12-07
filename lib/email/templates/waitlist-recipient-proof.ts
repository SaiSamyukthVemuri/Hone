import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";

export type WaitlistRecipientProofEmailInput = {
  studioName: string;
  code: string;
  windowMinutes: number;
  action: "book" | "decline";
};

export type WaitlistRecipientProofEmail = {
  subject: string;
  html: string;
  text: string;
};

export function waitlistRecipientProofSubject(studio: string): string {
  return `Your ${studio} confirmation code`;
}

export function minutesPhrase(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "a few minutes";
  const whole = Math.floor(minutes);
  if (whole <= 0) return "a few minutes";
  return whole === 1 ? "1 minute" : `${whole} minutes`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildWaitlistRecipientProofEmail(
  input: WaitlistRecipientProofEmailInput,
): WaitlistRecipientProofEmail {
  const studio = input.studioName.trim() || "your studio";
  const code = input.code.trim();
  const ttl = minutesPhrase(input.windowMinutes);
  const subject = waitlistRecipientProofSubject(studio);

  const consequence =
    input.action === "decline"
      ? `turn down the opening at ${studio}`
      : `book your consultation with ${studio}`;

  const text =
    `Enter the code below on the page you already have open to ${consequence}.\n\n` +
    `Your confirmation code is ${code}\n\n` +
    `The code expires in ${ttl} and can be used once. ` +
    `If you asked for a new code, any earlier code has already stopped working.\n\n` +
    `If you did not ask for this, you can ignore this email — nothing will ` +
    `happen without the code.\n\n` +
    `${studio} via Hone\n`;

  const studioH = escapeHtml(studio);
  const codeH = escapeHtml(code);
  const ttlH = escapeHtml(ttl);
  const consequenceH = escapeHtml(consequence);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          Your confirmation code.
        </td></tr>
        <tr><td style="padding-bottom:24px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          Enter this code on the page you already have open to ${consequenceH}.
        </td></tr>
        <tr><td style="padding:0 0 20px 0;">
          <div style="display:inline-block; padding:18px 28px; background:#FFFFFF; border:1px solid #E5E2DA; border-radius:6px; font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:30px; font-weight:600; letter-spacing:0.28em; line-height:1;">
            ${codeH}
          </div>
        </td></tr>
        <tr><td style="padding:20px 0 0 0; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          The code expires in ${ttlH} and can be used once. If you asked for a new code, any earlier code has already stopped working.
        </td></tr>
        <tr><td style="padding:12px 0 24px 0; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.65; color:#6B6B6B;">
          If you did not ask for this, you can ignore this email — nothing will happen without the code.
        </td></tr>
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          ${studioH} via Hone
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
