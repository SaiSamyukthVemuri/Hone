import { normalizePhoneForSms } from "./phone";

export const TOLLFREE_WAITLIST_SMS_SWITCH = "HONE_TOLLFREE_WAITLIST_SMS";

export const TOLLFREE_WAITLIST_SMS_LIFTED = "lifted";

export const TOLLFREE_WAITLIST_SKIP_REASON = "tollfree_waitlist_blocked" as const;

export const HONE_TOLLFREE_WAITLIST_BLOCKED_SENDER = "+18446320010";

// Constraint: the toll-free cutover runbook keeps TWILIO_MESSAGING_SERVICE_SID unset.
export function waitlistSmsBlockedForSender(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env[TOLLFREE_WAITLIST_SMS_SWITCH] === TOLLFREE_WAITLIST_SMS_LIFTED) return false;
  if (env.TWILIO_MESSAGING_SERVICE_SID) return false;
  return normalizePhoneForSms(env.TWILIO_FROM_NUMBER ?? null) === HONE_TOLLFREE_WAITLIST_BLOCKED_SENDER;
}
