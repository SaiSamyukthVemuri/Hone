import "server-only";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWaitlistJoinAckSms } from "@/lib/sms/templates";
import { normalizePhoneForSms, sendSmsSafely, type SendSmsResult } from "@/lib/sms/twilio";
import { STUDIO_NOT_ALLOWLISTED, studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { noteProviderOptOut } from "@/lib/sms/consent-ledger-store";
import { resolveStudioSmsSender, skipReasonForSenderRefusal } from "@/lib/sms/studio-sender";
import {
  claimWaitlistJoinAckSms,
  settleOutcomeForSend,
  settleSmsMessage,
  smsStatusCallbackUrl,
  type SmsSkipReason,
} from "@/lib/sms/delivery-ledger";
import { prospectMayReceiveSms } from "@/lib/waitlist/prospect-sms-consent";
import {
  lookupPhoneWideSuppression,
  type PhoneSuppressionAnswer,
} from "@/lib/sms/phone-suppression-lookup";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { waitlistTextChoiceReader, type WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";
import { ownStopStampSkip, textChoiceSkip } from "./text-choice";


export type WaitlistJoinAckSmsOutcome =
  | { state: "accepted" }
  | { state: "refused" | "unknown" }
  | { state: "skipped"; reason: SmsSkipReason }
  | { state: "not_claimed"; reason: string };

export const WAITLIST_JOIN_ACK_SMS_RETRY_DELAY_MS = 750;

function eligibilitySkip(target: {
  smsOptedOutAt: string | null;
  mobileVerifiedAt: string | null;
  smsConsentAt: string | null;
}): SmsSkipReason | null {
  const record = {
    sms_opted_out_at: target.smsOptedOutAt,
    mobile_verified_at: target.mobileVerifiedAt,
    sms_consent_at: target.smsConsentAt,
  };
  if (prospectMayReceiveSms(record)) return null;
  if (record.sms_opted_out_at) return "opted_out";
  return "no_consent";
}

function log(fields: Record<string, unknown>): void {
  console.log(
    JSON.stringify({ event: "waitlist_join_ack_sms", ...fields, timestamp: new Date().toISOString() }),
  );
}

export async function sendWaitlistJoinAckSms(args: {
  admin: SupabaseClient;
  studio: { id: string; name?: string | null };
  entryId: string;
  sleep?: (ms: number) => Promise<void>;
  phoneSuppression?: (phone: string, sender: string) => Promise<PhoneSuppressionAnswer>;
  textChoice?: () => Promise<WaitlistTextChoice>;
}): Promise<WaitlistJoinAckSmsOutcome> {

  const claim = await claimWaitlistJoinAckSms(args.admin, {
    studioId: args.studio.id,
    entryId: args.entryId,
  });
  if (claim.result !== "claimed") {
    log({ outcome: "not_claimed", reason: claim.result });
    return { state: "not_claimed", reason: claim.result };
  }

  const skip =
    (studioMaySendSms(args.studio.id) ? null : STUDIO_NOT_ALLOWLISTED) ??
    eligibilitySkip({ ...claim.target, smsOptedOutAt: null }) ??
    (normalizePhoneForSms(claim.target.phone) === null ? ("invalid_phone" as const) : null) ??
    (await ownStopStampSkip(args.admin, args.studio.id, claim.target)) ??
    (await textChoiceSkip(args.textChoice ?? waitlistTextChoiceReader(args.admin, { studioId: args.studio.id, entryId: args.entryId })));
  if (skip) {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: skip });
    log({ outcome: "skipped", reason: skip });
    return { state: "skipped", reason: skip };
  }

  const sender = await resolveStudioSmsSender(args.admin, args.studio.id);
  if (!sender.ok) {
    const noSender = skipReasonForSenderRefusal(sender.reason);
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: noSender });
    log({ outcome: "skipped", reason: noSender });
    return { state: "skipped", reason: noSender };
  }

  const phone = claim.target.phone as string;
  const suppression = await (args.phoneSuppression ??
    ((p: string, s: string) => lookupPhoneWideSuppression(args.admin, p, { sender: s })))(phone, sender.senderE164);
  const suppressionSkip: SmsSkipReason | null = !suppression.ok
    ? "suppression_check_failed"
    : suppression.suppressed
      ? "opted_out"
      : null;
  if (suppressionSkip) {
    await settleSmsMessage(args.admin, claim.messageId, {
      outcome: "skipped",
      skipReason: suppressionSkip,
    });
    log({ outcome: "skipped", reason: suppressionSkip });
    return { state: "skipped", reason: suppressionSkip };
  }

  const to = normalizePhoneForSms(phone) as string;
  const body = buildWaitlistJoinAckSms({ studioName: await resolveStudioSmsName(args.admin, args.studio) });
  const statusCallbackUrl = smsStatusCallbackUrl(claim.messageId);

  let result: SendSmsResult = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164 });
  if (!result.ok && result.attempt === "refused" && result.retryable) {
    await (args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(
      WAITLIST_JOIN_ACK_SMS_RETRY_DELAY_MS,
    );
    result = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164 });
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
          ? "A waitlist join acknowledgement text was refused by the provider; the person is on the waitlist and their acknowledgement email is unaffected."
          : "A waitlist join acknowledgement text may not have been sent (the provider's answer was lost); the person is on the waitlist and their acknowledgement email is unaffected.",
      studioId: args.studio.id,
      route: "lib/waitlist/delivery/join-ack-sms",
      safeDetails: {
        purpose: "waitlist_join_acknowledgement",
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
