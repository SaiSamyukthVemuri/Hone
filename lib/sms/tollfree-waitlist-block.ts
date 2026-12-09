export const TOLLFREE_WAITLIST_SMS_SWITCH = "HONE_TOLLFREE_WAITLIST_SMS";

export const TOLLFREE_WAITLIST_SMS_LIFTED = "lifted";

export const TOLLFREE_WAITLIST_SKIP_REASON = "tollfree_waitlist_blocked" as const;

const NANP_TOLL_FREE = /^\+1(800|833|844|855|866|877|888)\d{7}$/;

export function isTollFreeSender(e164: string): boolean {
  return NANP_TOLL_FREE.test(e164.replace(/[\s().-]/g, ""));
}

export function waitlistSmsBlockedForSender(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env[TOLLFREE_WAITLIST_SMS_SWITCH] === TOLLFREE_WAITLIST_SMS_LIFTED) return false;
  if ((env.TWILIO_MESSAGING_SERVICE_SID ?? "").trim() !== "") return true;
  return isTollFreeSender((env.TWILIO_FROM_NUMBER ?? "").trim());
}
