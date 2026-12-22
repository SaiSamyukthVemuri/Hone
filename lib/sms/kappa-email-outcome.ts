import {
  channelMode,
  REMINDER_TEXT_REFUSALS,
  SMS_PRE_PROVIDER_ERRORS,
  smsRefusedBeforeHandoff,
  type ModeNotification,
  type ModeRow,
} from "@/lib/messages/channel-mode";
import type { SmsSendResult } from "@/lib/sms/send-appointment";

// Constraint: the same two rules the booking page and the reminder job use to hand a text over to email.
function handsOverToEmail(kind: ModeNotification, outcome: Exclude<SmsSendResult, { ok: true }>): boolean {
  if (kind === "confirmation") return smsRefusedBeforeHandoff(outcome);
  if (outcome.skipped) return REMINDER_TEXT_REFUSALS.has(outcome.reason);
  return !("possiblySent" in outcome && outcome.possiblySent === true) && SMS_PRE_PROVIDER_ERRORS.has(outcome.error);
}

export function emailNote(input: { studio: ModeRow; kind: ModeNotification; hasEmail: boolean; wantsEmail: boolean; outcome: SmsSendResult }): string {
  const mode = channelMode(input.studio, input.kind);
  if (mode === "off" || mode === "sms") return "Email: none. Your message settings do not send this one by email.";
  if (!input.hasEmail) return "Email: none. This client has no email address.";
  if (!input.wantsEmail) return "Email: none. This client turned this email off.";
  if (mode === "email" || mode === "both") return "Email: the client still gets this one by email.";
  if (input.outcome.ok) return "Email: none. Your settings send email only when the text can't go.";
  return handsOverToEmail(input.kind, input.outcome)
    ? "Email: the client gets this one by email instead."
    : "Email: none. Hone does not switch to email for this reason.";
}
