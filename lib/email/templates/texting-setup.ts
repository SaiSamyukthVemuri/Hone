import { escapeHtml } from "@/lib/email/escape-html";
import { TEXTING_HREF } from "@/lib/sms/texting-overview";

export type TextingEmail = {
  studioName: string;
  origin: string;
  message: { kind: "news"; title: string; body: string } | { kind: "reminder"; step: "setup" | "correction" };
};

const SUPPORT = "hello@hone.care";
const CTA = "Open text messages";
const STOP = "You get this reminder at most three times. You can stop it on the same page.";

const REMINDER = {
  setup: {
    title: "Finish setting up texts",
    body: "Your clients can get appointment texts from your studio's own number. Open text messages to see your next step. Email reminders go out in the meantime.",
  },
  correction: {
    title: "Your texting request needs corrected details",
    body: "Twilio, our messaging provider, needs corrected details before your clients can get texts. Email reminders still go out.",
  },
} as const;

export function buildTextingEmail({ studioName, origin, message }: TextingEmail): { subject: string; html: string; text: string } {
  const studio = studioName.trim() || "Your studio";
  const { title, body } = message.kind === "news" ? message : REMINDER[message.step];
  const small = message.kind === "reminder" ? [STOP, `Questions? Email ${SUPPORT}.`] : [`Questions? Email ${SUPPORT}.`];
  const link = origin.replace(/\/+$/, "") + TEXTING_HREF;
  const subject = `${studio}: ${title}`;
  const font = "font-family:-apple-system, system-ui, sans-serif;";
  const row = (style: string, content: string) => `<tr><td style="${style}">${content}</td></tr>`;
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(subject)}</title></head>
  <body style="margin:0; padding:0; background-color:#FAFAF7; color:#0A0A0A;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF7; padding:40px 20px;"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
        ${row("padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px;", "Hone")}
        ${row("padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:26px; line-height:1.2;", escapeHtml(title))}
        ${row(`padding-bottom:8px; ${font} font-size:14px; color:#6B6B6B;`, escapeHtml(studio))}
        ${row(`padding-bottom:28px; ${font} font-size:16px; line-height:1.6;`, escapeHtml(body))}
        ${row("padding-bottom:28px;", `<a href="${escapeHtml(link)}" style="display:inline-block; padding:14px 28px; background-color:#0A0A0A; color:#FAFAF7; ${font} font-size:14px; font-weight:600; text-decoration:none;">${CTA}</a>`)}
        ${small.map((line) => row(`${font} font-size:12px; line-height:1.6; color:#6B6B6B;`, escapeHtml(line))).join("\n        ")}
      </table>
    </td></tr></table>
  </body>
</html>`;
  const text = [title, studio, "", body, "", `${CTA}: ${link}`, "", ...small].join("\n");
  return { subject, html, text };
}
