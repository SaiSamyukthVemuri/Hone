import "server-only";
import { withinSmsSendingHours } from "@/lib/sms/reminder-quiet-hours";
import { nameInText } from "@/lib/sms/name-in-text";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWaitlistInvitationSms } from "@/lib/sms/templates";
import { normalizePhoneForSms, sendSmsSafely } from "@/lib/sms/twilio";
import { isSmsDestinationBlocked, noteSmsSendDestination } from "@/lib/sms/destination-block";
import { noteProviderOptOut } from "@/lib/sms/consent-ledger-store";
import { skipReasonForSenderRefusal, smsDestinationScope } from "@/lib/sms/studio-sender";
import { resolveSenderWithinLimits } from "@/lib/sms/texting-limits";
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
import { sendWithOneRetry } from "./retry";
import { invitationEvidence, otpHistorySkip } from "./text-choice";


export type WaitlistInvitationSmsOutcome =
  | { state: "accepted" }
  | { state: "refused" | "unknown" }
  | { state: "skipped"; reason: SmsSkipReason }
  | { state: "not_claimed"; reason: string };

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

  const skipped = async (reason: SmsSkipReason): Promise<WaitlistInvitationSmsOutcome> => {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: reason });
    log({ outcome: "skipped", reason });
    return { state: "skipped", reason };
  };
  const phone = claim.target.phone;
  const to = normalizePhoneForSms(phone);
  const original = eligibilitySkip(claim.target);
  if (!phone || !to) return skipped(original ?? "invalid_phone");

  // Security: When 0410 masks a staff note, only the client's later agreement permits texts.
  const read = args.textChoice ?? waitlistTextChoiceReader(args.admin, {
    studioId: args.studio.id, invitationId: args.invitationId, expectedPhone: to,
  });
  const evidence = () => invitationEvidence(read, { versioned: original === null, phone: to });
  const initial = await evidence();
  if (initial.skip) return skipped(original === "opted_out" ? original : initial.skip);

  // Constraint: in quiet hours the invitation goes by email only; nothing is held or sent later (owner, 13 Dec).
  if (!withinSmsSendingHours(args.studio.timezone, args.nowMs ?? Date.now())) return skipped("quiet_hours");

  const sender = await resolveSenderWithinLimits(args.admin, args.studio.id);
  if (!sender.ok) return skipped(skipReasonForSenderRefusal(sender.reason));
  const textName = await nameInText(args.admin, sender.account, args.studio);
  if (textName === null) return skipped("no_approved_sender");
  if (initial.sender !== undefined && initial.sender !== sender.senderE164) return skipped("no_consent");
  if (initial.kind === "sms_otp" && sender.source !== "studio") return skipped("no_consent");

  if (await isSmsDestinationBlocked(args.admin, { studioId: args.studio.id, to, senderE164: sender.senderE164 })) {
    return skipped("destination_blocked");
  }
  const mayProceed = await noteSmsSendDestination(args.admin, {
    messageId: claim.messageId, to, senderE164: sender.senderE164, account: sender.account,
  });

  if (!mayProceed) return skipped("suppression_check_failed");
  const changedChoice = async (): Promise<SmsSkipReason | null> => {
    const current = await evidence();
    if (current.skip) return current.skip;
    return current.kind === initial.kind && current.sender === initial.sender ? null : "no_consent";
  };
  const recipientSkip = async (retry = false): Promise<SmsSkipReason | null> => {
    if (retry && initial.kind === "versioned") {
      const changed = await changedChoice();
      if (changed) return changed;
    }
    const suppression = await (args.phoneSuppression ??
      ((p: string) =>
        lookupPhoneWideSuppression(args.admin, p, {
          scope: "waitlist_send",
          sender: sender.senderE164,
          account: sender.account,
          entryStamp: claim.target.smsOptedOutAt,
        })))(phone);
    if (!suppression.ok) return "suppression_check_failed";
    if (suppression.suppressed) return "opted_out";
    // Security: A client may switch to email-only delivery during either STOP check.
    const changed = await changedChoice();
    if (changed || initial.kind === "versioned") return changed;
    const historySkip = await otpHistorySkip(args.admin, to, sender.senderE164);
    if (historySkip) return historySkip;
    return changedChoice();
  };
  const refusal = await recipientSkip();
  if (refusal) return skipped(refusal);

  const body = buildWaitlistInvitationSms({
    studioName: textName,
    invitationUrl: args.invitationUrl,
    expiresAtLabel: invitationExpiryLabel(new Date(claim.target.expiresAt), args.studio.timezone),
  });
  const statusCallbackUrl = smsStatusCallbackUrl(claim.messageId);

  const attempt = await sendWithOneRetry({
    admin: args.admin,
    studioId: args.studio.id,
    sender,
    sleep: args.sleep,
    send: () => sendSmsSafely({ account: sender.account, to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164, destinations: smsDestinationScope(sender) }),
    recipientSkip: () => recipientSkip(true),
  });
  if (attempt.skip !== null) return skipped(attempt.skip);
  const result = attempt.result;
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
