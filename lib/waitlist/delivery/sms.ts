import "server-only";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWaitlistInvitationSms } from "@/lib/sms/templates";
import { normalizePhoneForSms, sendSmsSafely, type SendSmsResult } from "@/lib/sms/twilio";
import { STUDIO_NOT_ALLOWLISTED, studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { noteProviderOptOut } from "@/lib/sms/consent-ledger-store";
import { resolveStudioSmsSender, skipReasonForSenderRefusal } from "@/lib/sms/studio-sender";
import {
  claimWaitlistInvitationSms,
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
import { invitationExpiryLabel } from "./policy";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { waitlistLiftReader, type WaitlistEntryLift } from "@/lib/sms/waitlist-reconsent-store";

// SMS-01 — a waitlist invitation's SMS, sent beside its email.
//
// ONE INVITATION ID = ONE DELIVERY EVENT, ON EVERY CHANNEL. The raw link token
// exists only in the memory of the request that minted the invitation (see
// send.ts), so this runs in that request or never. The database makes "at most
// one text per invitation" a fact: claim_waitlist_invitation_sms (0206) admits
// one claim per invitation id, and only while the invitation is live and the
// studio has switched waitlist SMS on.
//
// ELIGIBILITY IS NOT DECIDED HERE. prospectMayReceiveSms is the one authority:
// a STOP wins over everything, then recorded consent decides. Verification is
// optional (Roadmap v1.25, operator decision D4(2)). The claim returns the
// facts; this module applies the authority and records a skip with its reason
// when it says no. Three protections stay here:
// - the claim reads the consent and the phone from the same locked row, and
//   the database never lets a stored phone change, so the text goes to the
//   number the consent was recorded with;
// - a phone that does not normalise is never tried (`invalid_phone`);
// - a non-production deployment is fenced before any provider call
//   (`non_production_deployment`).
//
// RETRIES. Twilio takes no idempotency key, so an attempt whose answer is lost
// (`ambiguous`) is never repeated: it may already have reached the prospect.
// Only a DEFINITE non-acceptance that is worth repeating (rate limited, or a
// connection that never opened) is tried once more, inside this request --
// there is no later request that could hold the token.
//
// DELIVERY IS NOT LIFECYCLE. Nothing here reads or writes invitation state, and
// no outcome here can turn an issued invitation into a failed one.
//
// LOGGING. One structured line per invitation: the outcome word and a reason
// slug. No record id (MSG-007). Never the phone number, the link, the token or the body. A
// text the provider refused, or whose answer was lost, also raises ONE
// `sms_send_failed` warning: this path has no later retry, a refusal will never
// produce a delivery callback, and an unresolved answer may never get one. The
// warning is DURABLE: it is raised before the ledger's best-effort settle, so a
// settle that stalls, or an invocation killed during it, cannot swallow it.

export type WaitlistInvitationSmsOutcome =
  | { state: "accepted" }
  | { state: "refused" | "unknown" }
  | { state: "skipped"; reason: SmsSkipReason }
  /** No claim was taken: switched off, not live, already texted, or the
   *  claim could not be reached (fail closed). */
  | { state: "not_claimed"; reason: string };

/** The gap before the one permitted repeat of a definite, retryable refusal. */
export const WAITLIST_SMS_RETRY_DELAY_MS = 750;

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
  // The authority said no; name why, in the authority's own order.
  if (record.sms_opted_out_at) return "opted_out";
  return "no_consent";
}

// MSG-007: no record id (#828 G-26). The ledger row claimed above is the
// correlation an operator uses.
function log(fields: Record<string, unknown>): void {
  console.log(
    JSON.stringify({ event: "waitlist_invitation_sms", ...fields, timestamp: new Date().toISOString() }),
  );
}

export async function sendWaitlistInvitationSms(args: {
  admin: SupabaseClient;
  studio: { id: string; name?: string | null; timezone?: string | null };
  invitationId: string;
  /** The invitation's /invitation/<token> URL. Held in memory, never logged. */
  invitationUrl: string;
  /** Test seam for the retry gap. */
  sleep?: (ms: number) => Promise<void>;
  /** The phone-wide STOP read. Defaults to the database lookup. */
  phoneSuppression?: (phone: string) => Promise<PhoneSuppressionAnswer>;
  /** HON-93 / 0428: the client's verified re-consent at this studio, read once and only when something suppresses. Defaults to SQL. */
  reconsentLift?: () => Promise<WaitlistEntryLift>;
}): Promise<WaitlistInvitationSmsOutcome> {

  const claim = await claimWaitlistInvitationSms(args.admin, {
    studioId: args.studio.id,
    invitationId: args.invitationId,
  });
  if (claim.result !== "claimed") {
    log({ outcome: "not_claimed", reason: claim.result });
    return { state: "not_claimed", reason: claim.result };
  }

  // HON-93 / 0428: a verified re-consent at THIS studio may outrank the entry's own Twilio-STOP stamp, and SQL says which stamps it
  // outranks. Read only when the entry is stamped; a practitioner's withdrawal is never among them.
  const lift = args.reconsentLift ?? waitlistLiftReader(args.admin, { studioId: args.studio.id, invitationId: args.invitationId });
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

  // 0208 — STOP IS PHONE-WIDE, AND IT IS READ AT THE MOMENT OF SENDING. The
  // entry's own opt-out is already decided above; this asks whether the NUMBER
  // said STOP anywhere, including on a row created before this entry existed
  // or before this consent was recorded. A read that fails does not send.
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
  const body = buildWaitlistInvitationSms({
    studioName: await resolveStudioSmsName(args.admin, args.studio),
    invitationUrl: args.invitationUrl,
    // The DATABASE's deadline, as the claim returned it, rendered exactly as
    // the invitation email renders it.
    expiresAtLabel: invitationExpiryLabel(new Date(claim.target.expiresAt), args.studio.timezone),
  });
  const statusCallbackUrl = smsStatusCallbackUrl(claim.messageId);

  let result: SendSmsResult = await sendSmsSafely({ to, body, statusCallbackUrl, messagingServiceSid: sender.messagingServiceSid, from: sender.senderE164 });
  if (!result.ok && result.attempt === "refused" && result.retryable) {
    // Definitely not sent, and worth one more try: nothing can be duplicated.
    await (args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(
      WAITLIST_SMS_RETRY_DELAY_MS,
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
