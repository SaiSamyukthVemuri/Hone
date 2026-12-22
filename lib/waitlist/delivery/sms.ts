import "server-only";
import { withinSmsSendingHours } from "@/lib/sms/reminder-quiet-hours";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWaitlistInvitationSms } from "@/lib/sms/templates";
import { normalizePhoneForSms, sendSmsSafely, type SendSmsResult } from "@/lib/sms/twilio";
import { noteProviderOptOut } from "@/lib/sms/consent-ledger-store";
import { resolveStudioSmsSender, skipReasonForSenderRefusal, smsDestinationScope } from "@/lib/sms/studio-sender";
import {
  claimWaitlistInvitationSms,
  settleOutcomeForSend,
  settleSmsMessage,
  smsStatusCallbackUrl,
  type SmsSkipReason,
} from "@/lib/sms/delivery-ledger";
import { waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";
import {
  lookupPhoneWideSuppression,
  type PhoneSuppressionAnswer,
} from "@/lib/sms/phone-suppression-lookup";
import { invitationExpiryLabel } from "./policy";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { waitlistTextChoiceReader, type WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";
import { rememberTextChoice, textChoiceSkip } from "./text-choice";


export type WaitlistInvitationSmsOutcome =
  | { state: "accepted" }
  | { state: "refused" | "unknown" }
  | { state: "skipped"; reason: SmsSkipReason }
  | { state: "not_claimed"; reason: string };

export const WAITLIST_SMS_RETRY_DELAY_MS = 750;

function eligibilitySkip(target: {
  smsOptedOutAt: string | null;
  mobileVerifiedAt: string | null;
  smsConsentAt: string | null;
}): SmsSkipReason | null {
  return waitlistSmsEligibilitySkip({
    sms_opted_out_at: target.smsOptedOutAt,
    mobile_verified_at: target.mobileVerifiedAt,
    sms_consent_at: target.smsConsentAt,
  });
}

function log(fields: Record<string, unknown>): void {
  console.log(
    JSON.stringify({ event: "waitlist_invitation_sms", ...fields, timestamp: new Date().toISOString() }),
  );
}

export async function sendWaitlistInvitationSms(args: {
  admin: SupabaseClient;
  studio: { id: string; name?: string | null; timezone?: string | null };
  invitationId: string;
  invitationUrl: string;
  sleep?: (ms: number) => Promise<void>;
  phoneSuppression?: (phone: string) => Promise<PhoneSuppressionAnswer>;
  textChoice?: () => Promise<WaitlistTextChoice>;
  nowMs?: number;
}): Promise<WaitlistInvitationSmsOutcome> {

  const claim = await claimWaitlistInvitationSms(args.admin, {
    studioId: args.studio.id,
    invitationId: args.invitationId,
  });
  if (claim.result !== "claimed") {
    log({ outcome: "not_claimed", reason: claim.result });
    return { state: "not_claimed", reason: claim.result };
  }

  const choice = rememberTextChoice(args.textChoice ?? waitlistTextChoiceReader(args.admin, { studioId: args.studio.id, invitationId: args.invitationId }));
  const skip =
    eligibilitySkip(claim.target) ??
    (normalizePhoneForSms(claim.target.phone) === null ? ("invalid_phone" as const) : null) ??
    (await textChoiceSkip(choice.read));
  if (skip) {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: skip });
    log({ outcome: "skipped", reason: skip });
    return { state: "skipped", reason: skip };
  }

  // Constraint: in quiet hours the invitation goes by email only; nothing is held or sent later (owner, 13 Dec).
  if (!withinSmsSendingHours(args.studio.timezone, args.nowMs ?? Date.now())) {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: "quiet_hours" });
    log({ outcome: "skipped", reason: "quiet_hours" });
    return { state: "skipped", reason: "quiet_hours" };
  }

  const sender = await resolveStudioSmsSender(args.admin, args.studio.id);
  if (!sender.ok) {
    const noSender = skipReasonForSenderRefusal(sender.reason);
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: noSender });
    log({ outcome: "skipped", reason: noSender });
    return { state: "skipped", reason: noSender };
  }
  const agreementSkip = choice.senderSkip(sender.senderE164);
  if (agreementSkip) {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: agreementSkip });
    log({ outcome: "skipped", reason: agreementSkip });
    return { state: "skipped", reason: agreementSkip };
  }

  const phone = claim.target.phone as string;
  const readSuppressionSkip = async (): Promise<SmsSkipReason | null> => {
    const suppression = await (args.phoneSuppression ??
      ((p: string) =>
        lookupPhoneWideSuppression(args.admin, p, {
          scope: "waitlist_send",
          sender: sender.senderE164,
          entryStamp: claim.target.smsOptedOutAt,
        })))(phone);
    if (!suppression.ok) return "suppression_check_failed";
    return suppression.suppressed ? "opted_out" : null;
  };
  const suppressionSkip = await readSuppressionSkip();
  if (suppressionSkip) {
    await settleSmsMessage(args.admin, claim.messageId, {
      outcome: "skipped",
      skipReason: suppressionSkip,
    });
    log({ outcome: "skipped", reason: suppressionSkip });
    return { state: "skipped", reason: suppressionSkip };
  }

  const to = normalizePhoneForSms(phone) as string;
  const body = buildWaitlistInvitationSms({
    studioName: await resolveStudioSmsName(args.admin, args.studio),
    invitationUrl: args.invitationUrl,
    expiresAtLabel: invitationExpiryLabel(new Date(claim.target.expiresAt), args.studio.timezone),
  });
  const statusCallbackUrl = smsStatusCallbackUrl(claim.messageId);

  let result: SendSmsResult = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164, destinations: smsDestinationScope(sender) });
  if (!result.ok && result.attempt === "refused" && result.retryable) {
    await (args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(
      WAITLIST_SMS_RETRY_DELAY_MS,
    );
    // Security: a STOP or an email-only choice can land during the wait, so both are read again.
    const retrySkip =
      (await textChoiceSkip(choice.read)) ?? choice.senderSkip(sender.senderE164) ?? (await readSuppressionSkip());
    if (retrySkip) {
      await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: retrySkip });
      log({ outcome: "skipped", reason: retrySkip });
      return { state: "skipped", reason: retrySkip };
    }
    result = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164, destinations: smsDestinationScope(sender) });
  }
  await noteProviderOptOut(args.admin, to, result, sender.senderE164);

  const settle = settleOutcomeForSend(result);
  log({
    outcome: settle.outcome,
    ...(settle.outcome === "skipped" ? { reason: settle.skipReason } : {}),
    ...(result.ok ? { messageSid: result.messageSid } : { error: result.error }),
  });
  if (settle.outcome === "refused" || settle.outcome === "unknown") {
    await recordOpsAlert({
      severity: "warning",
      event: "sms_send_failed",
      message:
        settle.outcome === "refused"
          ? "A waitlist invitation text was refused by the provider; the invitation email is unaffected."
          : "A waitlist invitation text may not have been sent (the provider's answer was lost); the invitation email is unaffected.",
      studioId: args.studio.id,
      route: "lib/waitlist/delivery/sms",
      safeDetails: {
        purpose: "waitlist_invitation",
        sms_message_id: claim.messageId,
        outcome: settle.outcome,
        error: result.ok ? null : result.error,
        provider_error_code: result.ok ? null : (result.providerErrorCode ?? null),
      },
    });
  }
  await settleSmsMessage(args.admin, claim.messageId, settle);
  if (settle.outcome === "skipped") return { state: "skipped", reason: settle.skipReason };
  return { state: settle.outcome };
}
