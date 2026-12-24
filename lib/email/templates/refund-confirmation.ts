import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { escapeHtml } from "@/lib/email/escape-html";
import { withReference } from "@/lib/email/subject-reference";

export type RefundMethod = "card" | "cash" | "e_transfer" | "other";

export type RefundConfirmationEmailInput = {
  studioName: string;
  clientName: string;
  scope: "full" | "partial";
  refundAmountLabel: string;
  originalAmountLabel: string;
  method: RefundMethod;
  appointmentDateLabel: string | null;
  studioContactEmail: string | null;
  reference: string;
};

export type RefundConfirmationEmail = { subject: string; html: string; text: string };

const SANS = "-apple-system, system-ui, sans-serif";

function howItArrives(method: RefundMethod, studio: string): string {
  switch (method) {
    case "card":
      return "It goes back to the card you paid with. Depending on your bank, it can take 5 to 10 business days to show on your statement.";
    case "cash":
      return `${studio} returned it to you in cash.`;
    case "e_transfer":
      return `${studio} returned it to you by e-transfer.`;
    default:
      return `${studio} returned it to you outside Hone.`;
  }
}

export function buildRefundConfirmationEmail(input: RefundConfirmationEmailInput): RefundConfirmationEmail {
  const studio = input.studioName.trim() || "your studio";
  const name = input.clientName.trim();
  const full = input.scope === "full";
  const subject = withReference(full ? "Your payment was refunded" : "Part of your payment was refunded", input.reference);
  const heading = full ? "Your payment was refunded." : "Part of your payment was refunded.";
  const lead = full
    ? `${studio} refunded your payment of ${input.originalAmountLabel} in full.`
    : `${studio} refunded ${input.refundAmountLabel} of your ${input.originalAmountLabel} payment.`;
  const facts: Array<[string, string]> = [
    ["Refund", input.refundAmountLabel],
    ["Type", full ? "Full refund" : "Partial refund"],
    ["Original payment", input.originalAmountLabel],
  ];
  if (input.appointmentDateLabel) facts.push(["Appointment", input.appointmentDateLabel]);
  const arrives = howItArrives(input.method, studio);
  const contact = input.studioContactEmail?.trim() || null;
  const questions = contact
    ? `Questions? Reply to this email or contact ${studio} at ${contact}.`
    : `Questions? Reply to this email or contact ${studio}.`;

  const text =
    `${name ? `Hi ${name},\n\n` : ""}` +
    `${lead}\n\n` +
    facts.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${arrives}\n\n${questions}\n\n${studio} via Hone\n`;

  const studioH = escapeHtml(studio);
  const rows = facts
    .map(([k, v]) =>
      `<tr><td style="padding:6px 16px 6px 0; font-family:${SANS}; font-size:13px; color:#6B6B6B; vertical-align:top;">${escapeHtml(k)}</td>` +
      `<td style="padding:6px 0; font-family:${SANS}; font-size:15px; color:#0A0A0A;">${escapeHtml(v)}</td></tr>`)
    .join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(heading)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">${studioH}</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">${escapeHtml(heading)}</td></tr>
        <tr><td style="padding-bottom:20px; font-family:${SANS}; font-size:16px; line-height:1.6;">
          ${name ? `Hi ${escapeHtml(name)},<br/><br/>` : ""}${escapeHtml(lead)}
        </td></tr>
        <tr><td style="padding-bottom:20px;"><table role="presentation" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
        <tr><td style="padding-bottom:20px; font-family:${SANS}; font-size:16px; line-height:1.6;">${escapeHtml(arrives)}</td></tr>
        <tr><td style="padding:20px 0 24px 0; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:13px; line-height:1.65; color:#6B6B6B;">${escapeHtml(questions)}</td></tr>
        <tr><td style="padding-top:8px; font-family:${SANS}; font-size:12px; color:#6B6B6B;">Reference: ${escapeHtml(input.reference)}</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return {
    subject,
    html: withPreheader(html, clientPreheader(studio)),
    text: withTextPreheader(text, clientPreheader(studio)),
  };
}
