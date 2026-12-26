import { markdownLiteToHtml } from "@/lib/email/markdown-lite";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { escapeHtml } from "@/lib/email/escape-html";

const SANS = "font-family:-apple-system, system-ui, sans-serif;";
const SERIF = "font-family:Georgia, serif; font-weight:700;";
export const EMAIL = {
  body: `${SANS} font-size:16px; line-height:1.6; color:#0A0A0A;`,
  muted: `${SANS} font-size:14px; line-height:1.6; color:#6B6B6B;`,
  heading: `${SERIF} font-size:18px; color:#0A0A0A;`,
} as const;

export const emailRow = (html: string, style: string, pad = 16) => `<tr><td style="padding-bottom:${pad}px; ${style}">${html}</td></tr>`;
export const emailButton = (href: string, label: string) =>
  emailRow(`<a href="${escapeHtml(href)}" style="display:inline-block; padding:14px 28px; background-color:#0A0A0A; color:#FAFAF7; ${SANS} font-size:15px; font-weight:600; text-decoration:none;">${escapeHtml(label)}</a>`, "");
export const emailTable = (rows: { label: string; value: string }[]) =>
  `<tr><td style="padding-bottom:16px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows
    .map(({ label, value }) => `<tr><td style="padding:8px 16px 8px 0; border-top:1px solid #E5E2DA; vertical-align:top; width:36%; ${EMAIL.muted}">${escapeHtml(label)}</td><td style="padding:8px 0; border-top:1px solid #E5E2DA; vertical-align:top; ${SANS} font-size:14px; line-height:1.6; color:#0A0A0A;">${escapeHtml(value)}</td></tr>`)
    .join("")}</table></td></tr>`;

const footerLink = (href: string, label: string) => `<a href="${escapeHtml(href)}" style="color:#6B6B6B;">${escapeHtml(label)}</a>`;

export function emailPage(input: { subject: string; title: string; origin: string; rows: string[] }): string {
  const { subject, title, origin, rows } = input;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0; padding:0; background-color:#FAFAF7; color:#0A0A0A;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF7; padding:40px 20px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
            ${emailRow("Hone", SERIF + " font-size:18px; letter-spacing:-0.02em; color:#0A0A0A;", 24)}
            ${emailRow(escapeHtml(title), SERIF + " font-size:28px; letter-spacing:-0.02em; line-height:1.15; color:#0A0A0A;")}
            ${rows.join("\n            ")}
            <tr><td style="padding:12px 0 16px; border-top:1px solid #E5E2DA;"></td></tr>
            ${emailRow(`Questions? Email ${footerLink("mailto:" + HONE_CONTACT, HONE_CONTACT)}. ${footerLink(origin + "/terms", "Terms of Service")} and ${footerLink(origin + "/privacy", "Privacy Policy")}.`, SANS + " font-size:12px; line-height:1.6; color:#6B6B6B;", 8)}
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export const emailFooterText = (origin: string) => [`Questions? Email ${HONE_CONTACT}.`, `Terms of Service: ${origin}/terms`, `Privacy Policy: ${origin}/privacy`];

// Security: a name is escaped in the source only, so never put one in the subject.
export function letter(subject: string, source: string): { subject: string; html: string; text: string } {
  const body = markdownLiteToHtml(source.replace(/https:\/\/\S+/g, (url) => `[${url}](${url})`));
  return {
    subject,
    text: source.replaceAll("**", ""),
    html: `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${subject}</title></head>
  <body style="margin:0; padding:24px 20px; background-color:#FFFFFF;"><div style="max-width:560px; ${EMAIL.body}">${body}</div></body>
</html>`,
  };
}
