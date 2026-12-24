import { escapeHtml } from "@/lib/email/escape-html";
import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { sanitizeStudioDisplayName } from "@/lib/email/studio-identity";
import { withReference } from "@/lib/email/subject-reference";

export type WaitlistClientNoticeEmail = { subject: string; html: string; text: string };

const SANS = "-apple-system, system-ui, sans-serif";

function shell(studio: string, heading: string, paragraphs: string[], reference: string): string {
  const studioH = escapeHtml(studio || "Hone");
  const body = paragraphs
    .map((p) => `<tr><td style="padding-bottom:16px; font-family:${SANS}; font-size:16px; line-height:1.6;">${escapeHtml(p)}</td></tr>`)
    .join("\n        ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(heading)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">${studioH}</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">${escapeHtml(heading)}</td></tr>
        ${body}
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:${SANS}; font-size:12px; color:#6B6B6B;">Reference: ${escapeHtml(reference)}</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function finish(studio: string, subject: string, heading: string, paragraphs: string[], reference: string): WaitlistClientNoticeEmail {
  const footer = studio ? `${studio} via Hone` : "Hone";
  const text = `${heading}\n\n${paragraphs.join("\n\n")}\n\n${footer}\nReference: ${reference}\n`;
  const pre = clientPreheader(studio);
  return { subject, html: withPreheader(shell(studio, heading, paragraphs, reference), pre), text: withTextPreheader(text, pre) };
}

export type WaitlistInvitationReminderInput = {
  studioName: string;
  expiresAtLabel: string;
  sentOnLabel: string | null;
  studioContactEmail: string | null;
  invitationReference: string;
};

// Security: no link; tokens are stored hashed, so the reminder points to the original invitation email.
export function buildWaitlistInvitationReminderEmail(input: WaitlistInvitationReminderInput): WaitlistClientNoticeEmail {
  const studio = sanitizeStudioDisplayName(input.studioName) ?? "";
  const who = studio || "the studio";
  const subject = withReference(studio ? `Reminder: your invitation to book with ${studio} expires soon` : "Reminder: your invitation to book expires soon", input.invitationReference);
  const heading = "Your invitation expires soon.";
  const where = input.sentOnLabel
    ? `To book, open the invitation email we sent you on ${input.sentOnLabel} and use the link in it.`
    : "To book, open the invitation email we sent you and use the link in it.";
  const contact = input.studioContactEmail?.trim();
  return finish(studio, subject, heading, [
    `Your invitation to book a consultation with ${who} expires ${input.expiresAtLabel.trim() || "soon"}.`,
    `${where} For your security, this reminder does not include the link.`,
    "If you no longer want this opening, you don't need to do anything. It will pass to the next person when it expires.",
    contact ? `Can't find the invitation? Contact ${who} at ${contact}.` : `Can't find the invitation? Contact ${who}.`,
  ], input.invitationReference);
}

export type WaitlistWithdrawnInput = {
  studioName: string;
  kind: "invitation_withdrawn" | "removed_from_waitlist";
  studioContactEmail: string | null;
  reference: string;
};

export function buildWaitlistWithdrawnEmail(input: WaitlistWithdrawnInput): WaitlistClientNoticeEmail {
  const studio = sanitizeStudioDisplayName(input.studioName) ?? "";
  const who = studio || "the studio";
  const contact = input.studioContactEmail?.trim();
  const ask = contact ? `If you have questions, contact ${who} at ${contact}.` : `If you have questions, contact ${who}.`;
  if (input.kind === "invitation_withdrawn") {
    return finish(studio, withReference(studio ? `Your invitation to book with ${studio} was withdrawn` : "Your invitation to book was withdrawn", input.reference),
      "Your invitation was withdrawn.", [
        `${who[0].toUpperCase()}${who.slice(1)} has withdrawn the invitation to book a consultation that we sent you. The link in that email no longer works.`,
        ask,
      ], input.reference);
  }
  return finish(studio, withReference(studio ? `You're no longer on the ${studio} waitlist` : "You're no longer on the waitlist", input.reference),
    "You're no longer on the waitlist.", [
      `${who[0].toUpperCase()}${who.slice(1)} has taken you off its waitlist, so you won't receive invitations from it.`,
      ask,
    ], input.reference);
}
