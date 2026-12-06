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
import { waitlistLiftReader, type WaitlistEntryLift } from "@/lib/sms/waitlist-reconsent-store";

// SMS-04 — the ONE text a genuinely new waitlist join gets.
//
// WHO. Only a person who just joined on the public form and answered Yes, with
// a usable number and no STOP. The database decides "genuinely new" and "once":
// claim_waitlist_join_ack_sms (0210) admits one claim per entry, only for a
// still-waiting public-form entry whose consent is the form's own Yes recorded
// in the join itself, only within 15 minutes of the join, only once per number
// per 24 hours, and only while the studio's waitlist texts are on. Nobody
// already on a waitlist can qualify: consent recorded later (an owner's record,
// a backfill) is never the form's own, and turning the switch on runs nothing.
//
// WHEN. Called once, from the join request, after the database committed the
// entry and after the response was sent (waitlist-actions.ts). A duplicate
// submission never reaches here: the join answers already_waiting and creates
// no entry.
//
// THE SAME PROTECTIONS AS THE INVITATION TEXT (sms.ts), in the same order:
// - prospectMayReceiveSms is the one eligibility authority (STOP first, then
//   recorded consent; verification optional, D4(2));
// - a number that does not normalise is never tried (`invalid_phone`);
// - STOP is re-read PHONE-WIDE just before sending, and a failed read sends
//   nothing (`opted_out` / `suppression_check_failed`);
// - the production fence lives in sendSmsSafely (`non_production_deployment`).
// Every skip is settled on the claimed row with its reason.
//
// RETRIES. An attempt whose answer was lost (`ambiguous`) is never repeated:
// it may already have reached the person. Only a definite, retryable refusal
// is tried once more, inside this request.
//
// NOTHING ELSE. No entry state is read or written, the join's result and its
// emails are unaffected by any outcome here, and this never throws.
//
// LOGGING. One structured line per join: the outcome and a reason slug. No
// record id (MSG-007).
// Never the phone number or the body. A refused or lost text also raises ONE
// durable `sms_send_failed` warning, before the best-effort ledger settle.

export type WaitlistJoinAckSmsOutcome =
  | { state: "accepted" }
  | { state: "refused" | "unknown" }
  | { state: "skipped"; reason: SmsSkipReason }
  /** No claim was taken: switched off, not a new self-service join with its
   *  own Yes, already texted, or the claim could not be reached (fail closed). */
  | { state: "not_claimed"; reason: string };

/** The gap before the one permitted repeat of a definite, retryable refusal. */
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

// MSG-007: no record id (#828 G-26). The ledger row claimed above is the
// correlation an operator uses.
function log(fields: Record<string, unknown>): void {
  console.log(
    JSON.stringify({ event: "waitlist_join_ack_sms", ...fields, timestamp: new Date().toISOString() }),
  );
}

export async function sendWaitlistJoinAckSms(args: {
  admin: SupabaseClient;
  studio: { id: string; name?: string | null };
  /** The entry the join just created. */
  entryId: string;
  /** Test seam for the retry gap. */
  sleep?: (ms: number) => Promise<void>;
  /** The phone-wide STOP read. Defaults to the database lookup. */
  phoneSuppression?: (phone: string) => Promise<PhoneSuppressionAnswer>;
  /** HON-93 / 0428: the client's verified re-consent at this studio, read once and only when something suppresses. Defaults to SQL. */
  reconsentLift?: () => Promise<WaitlistEntryLift>;
}): Promise<WaitlistJoinAckSmsOutcome> {

  const claim = await claimWaitlistJoinAckSms(args.admin, {
    studioId: args.studio.id,
    entryId: args.entryId,
  });
  if (claim.result !== "claimed") {
    log({ outcome: "not_claimed", reason: claim.result });
    return { state: "not_claimed", reason: claim.result };
  }

  // HON-93 / 0428: a verified re-consent at THIS studio may outrank the entry's own Twilio-STOP stamp, and SQL says which stamps it
  // outranks. Read only when the entry is stamped; a practitioner's withdrawal is never among them.
  const lift = args.reconsentLift ?? waitlistLiftReader(args.admin, { studioId: args.studio.id, entryId: args.entryId });
  const ownStampLifted =
    Boolean(claim.target.smsOptedOutAt) && studioMaySendSms(args.studio.id) && (await lift()).entryStampCleared;

  // HON-93: a studio outside HONE_SMS_STUDIO_ALLOWLIST sends nothing on the shared sender; the claimed row is settled as skipped.
  const skip =
    (studioMaySendSms(args.studio.id) ? null : STUDIO_NOT_ALLOWLISTED) ??
    eligibilitySkip(ownStampLifted ? { ...claim.target, smsOptedOutAt: null } : claim.target) ??
    (normalizePhoneForSms(claim.target.phone) === null ? ("invalid_phone" as const) : null);
  if (skip) {
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: skip });
    log({ outcome: "skipped", reason: skip });
    return { state: "skipped", reason: skip };
  }

  // HON-93 / 0423: the studio's own APPROVED sender, or no text (a recorded skip, never a fallback to Hone's number). The email is unaffected.
  const sender = await resolveStudioSmsSender(args.admin, args.studio.id);
  if (!sender.ok) {
    const noSender = skipReasonForSenderRefusal(sender.reason);
    await settleSmsMessage(args.admin, claim.messageId, { outcome: "skipped", skipReason: noSender });
    log({ outcome: "skipped", reason: noSender });
    return { state: "skipped", reason: noSender };
  }

  // STOP IS PHONE-WIDE, AND IT IS READ AT THE MOMENT OF SENDING: the number may
  // have said STOP on any client or prospect row, in any studio, before this
  // entry existed. A read that fails does not send.
  const phone = claim.target.phone as string;
  // Waitlist texts are suppressed by ANY STOP at ANY number, lifted or not (Sam, 5 Dec 2026); the studio's own sender is still the one the
  // text leaves from.
  const suppression = await (args.phoneSuppression ??
    ((p: string) => lookupPhoneWideSuppression(args.admin, p, { assessLift: lift })))(phone);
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
    // Definitely not sent, and worth one more try: nothing can be duplicated.
    await (args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(
      WAITLIST_JOIN_ACK_SMS_RETRY_DELAY_MS,
    );
    result = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164 });
  }
  // 21610: the provider already blocks this pair; Hone records it as a STOP on this sender (lib/sms/consent-ledger-store.ts).
  await noteProviderOptOut(args.admin, to, result, sender.senderE164);

  const settle = settleOutcomeForSend(result);
  log({
    outcome: settle.outcome,
    ...(settle.outcome === "skipped" ? { reason: settle.skipReason } : {}),
    // The provider SID, as sms_sent carries it: correlates without a record id.
    ...(result.ok ? { messageSid: result.messageSid } : { error: result.error }),
  });
  // The durable failure alert first; the ledger settle below is best-effort.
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
