import { normalizePhoneForSms } from "@/lib/sms/phone";
import {
  WAITLIST_PHONE_REQUIRED,
  WAITLIST_PHONE_TOO_LONG,
  validateWaitlistPhone,
} from "./signup-contact";

export const PHONE_MASK_DIGITS = 4;

export const CONTACT_PHONE_SHAPE = /^\+[1-9][0-9]{7,14}$/;
export const CONTACT_PHONE_MAX_LENGTH = 16;

export type ContactPhoneProblem = "required" | "invalid" | "too_long";
export type ContactPhoneCheck = { ok: true; e164: string } | { ok: false; problem: ContactPhoneProblem };

export const CONTACT_PHONE_PROBLEM_COPY: Record<ContactPhoneProblem, string> = {
  required: "Your phone number is required.",
  invalid: "Enter a valid phone number.",
  too_long: "Please shorten your phone number.",
};

const PHONE_CHARS = /^[+\d\s().\-]+$/;

function usableE164(raw: string): string | null {
  const trimmed = raw.trim();
  if (!PHONE_CHARS.test(trimmed)) return null;
  const e164 = normalizePhoneForSms(trimmed);
  if (e164 === null || e164.length > CONTACT_PHONE_MAX_LENGTH || !CONTACT_PHONE_SHAPE.test(e164)) return null;
  return e164;
}

export function validateDeclineContactPhone(raw: unknown): ContactPhoneCheck {
  if (typeof raw !== "string") return { ok: false, problem: "required" };
  const check = validateWaitlistPhone(raw);
  if (!check.ok) {
    if (check.error === WAITLIST_PHONE_REQUIRED) return { ok: false, problem: "required" };
    if (check.error === WAITLIST_PHONE_TOO_LONG) return { ok: false, problem: "too_long" };
    return { ok: false, problem: "invalid" };
  }
  const e164 = usableE164(check.phone);
  return e164 === null ? { ok: false, problem: "invalid" } : { ok: true, e164 };
}

export type OnFileHint = { available: true; lastDigits: string } | { available: false };

export function maskOnFilePhone(entryPhone: unknown): OnFileHint {
  if (typeof entryPhone !== "string") return { available: false };
  const e164 = usableE164(entryPhone);
  if (e164 === null) return { available: false };
  const digits = e164.replace(/\D/g, "");
  if (digits.length < PHONE_MASK_DIGITS * 2) return { available: false };
  return { available: true, lastDigits: digits.slice(-PHONE_MASK_DIGITS) };
}

export function onFileHintText(hint: OnFileHint): string | null {
  return hint.available ? `the number ending ${hint.lastDigits}` : null;
}

export type ContactChoiceInput = { useOnFile?: unknown; contactPhone?: unknown };
export type ContactChoice =
  | { ok: true; kind: "on_file" }
  | { ok: true; kind: "typed"; e164: string }
  | { ok: false; problem: ContactPhoneProblem | "choose_one" | "no_number_on_file" };

export function resolveContactChoice(input: ContactChoiceInput, entryPhone: unknown): ContactChoice {
  const confirming = input.useOnFile === true;
  const typedRaw = typeof input.contactPhone === "string" ? input.contactPhone.trim() : "";
  const typing = typedRaw.length > 0;
  if (confirming && typing) return { ok: false, problem: "choose_one" };
  if (confirming) {
    return maskOnFilePhone(entryPhone).available ? { ok: true, kind: "on_file" } : { ok: false, problem: "no_number_on_file" };
  }
  if (!typing) {
    return { ok: false, problem: maskOnFilePhone(entryPhone).available ? "choose_one" : "required" };
  }
  const check = validateDeclineContactPhone(typedRaw);
  return check.ok ? { ok: true, kind: "typed", e164: check.e164 } : { ok: false, problem: check.problem };
}
