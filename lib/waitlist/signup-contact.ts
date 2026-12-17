import { normalizePhoneForSms } from "@/lib/sms/phone";

export const WAITLIST_PHONE_MAX = 40;

export const WAITLIST_PHONE_LABEL = "Phone number";

export const WAITLIST_PHONE_HELP =
  "A phone number is required so we can contact you. Please check that this is your own number.";

export const WAITLIST_PHONE_REQUIRED = "Your phone number is required.";

export const WAITLIST_PHONE_INVALID = "Enter a valid phone number.";

export const WAITLIST_PHONE_TOO_LONG = "Please shorten your phone number.";

export const NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED =
  "Please choose Yes or No for text messages.";

export type WaitlistPhoneCheck =
  | { ok: true; phone: string }
  | { ok: false; error: string };

export function validateWaitlistPhone(raw: string | null | undefined): WaitlistPhoneCheck {
  const phone = (raw ?? "").trim();
  if (phone.length === 0) return { ok: false, error: WAITLIST_PHONE_REQUIRED };
  if (phone.length > WAITLIST_PHONE_MAX) return { ok: false, error: WAITLIST_PHONE_TOO_LONG };
  if (normalizePhoneForSms(phone) === null) return { ok: false, error: WAITLIST_PHONE_INVALID };
  return { ok: true, phone };
}
