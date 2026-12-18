import "server-only";
import { isSupportedSmsDestination, SMS_CA_US_ONLY } from "@/lib/sms/phone";
import { normalizePhoneForSms } from "@/lib/sms/twilio";
import {
  NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED,
  validateWaitlistPhone,
  WAITLIST_PHONE_MAX,
} from "@/lib/waitlist/signup-contact";

export { NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED, WAITLIST_PHONE_MAX };

export const NEW_CLIENT_WAITLIST_SLUGS_ENV = "NEW_CLIENT_WAITLIST_STUDIO_SLUGS";

export const NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV =
  "NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS";

export const NEW_CLIENT_WAITLIST_REFUSAL_CODE = "new_client_waitlist" as const;

export const NEW_CLIENT_WAITLIST_BOOKING_REFUSAL =
  "New-client booking is currently by waitlist. Please join the waitlist.";

export const NEW_CLIENT_WAITLIST_SUBMIT_FAILED =
  "We couldn't record your waitlist request. Please try again in a moment.";

export const NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED =
  "We couldn't confirm your waitlist request. Please contact the studio before submitting again.";

export const WAITLIST_NAME_MAX = 120;
export const WAITLIST_EMAIL_MAX = 254;
export const WAITLIST_SLUG_MAX = 100;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EMPTY_SLUGS: ReadonlySet<string> = new Set<string>();

function parseWaitlistSlugs(raw: string | undefined): ReadonlySet<string> {
  if (!raw) return EMPTY_SLUGS;
  const slugs = new Set<string>();
  for (const entry of raw.split(",")) {
    const slug = entry.trim().toLowerCase();
    if (slug.length > 0) slugs.add(slug);
  }
  return slugs;
}

function slugIsListed(envVar: string, studioSlug: string | null | undefined): boolean {
  const slug = typeof studioSlug === "string" ? studioSlug.trim().toLowerCase() : "";
  if (slug.length === 0) return false;
  return parseWaitlistSlugs(process.env[envVar]).has(slug);
}

export function isNewClientWaitlistEnabled(
  studioSlug: string | null | undefined,
): boolean {
  return slugIsListed(NEW_CLIENT_WAITLIST_SLUGS_ENV, studioSlug);
}

export function isNewClientWaitlistDurableEnabled(
  studioSlug: string | null | undefined,
): boolean {
  return slugIsListed(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, studioSlug);
}

export type WaitlistSubmission = {
  name: string;
  email: string;
  phone: string;
};

export type WaitlistValidation =
  | { ok: true; value: WaitlistSubmission }
  | { ok: false; error: string };

export function validateWaitlistSubmission(raw: {
  name: string;
  email: string;
  phone: string | null;
}): WaitlistValidation {
  const name = raw.name.trim();
  if (name.length === 0) return { ok: false, error: "Your name is required." };
  if (name.length > WAITLIST_NAME_MAX) {
    return { ok: false, error: "Please shorten your name." };
  }

  const email = raw.email.trim().toLowerCase();
  if (email.length === 0 || email.length > WAITLIST_EMAIL_MAX || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  const phone = validateWaitlistPhone(raw.phone);
  if (!phone.ok) return { ok: false, error: phone.error };

  return {
    ok: true,
    value: { name, email, phone: phone.phone },
  };
}

export type NewClientWaitlistResult =
  | { ok: true }
  | { ok: false; error: string };

export const NEW_CLIENT_WAITLIST_SMS_NEEDS_PHONE =
  "To get texts, add your mobile number, or choose No.";

export const NEW_CLIENT_WAITLIST_SMS_CA_US_ONLY = `${SMS_CA_US_ONLY} Enter one, or choose No.`;

export const WAITLIST_SMS_PHONE_MIN_DIGITS = 7;

export function validateWaitlistSmsAnswer(input: {
  answer: boolean | null;
  phone: string | null;
}): { ok: true; smsConsent: boolean } | { ok: false; error: string } {
  if (input.answer === null) {
    return { ok: false, error: NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED };
  }
  if (input.answer) {
    const e164 = normalizePhoneForSms(input.phone);
    if (e164 === null) return { ok: false, error: NEW_CLIENT_WAITLIST_SMS_NEEDS_PHONE };
    if (!isSupportedSmsDestination(e164)) return { ok: false, error: NEW_CLIENT_WAITLIST_SMS_CA_US_ONLY };
  }
  return { ok: true, smsConsent: input.answer };
}
