const VALID_E164_DIGIT_RANGE = { min: 8, max: 15 } as const;

export function normalizePhoneForSms(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    if (
      digits.length >= VALID_E164_DIGIT_RANGE.min &&
      digits.length <= VALID_E164_DIGIT_RANGE.max
    ) {
      return `+${digits}`;
    }
    return null;
  }

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export function normalizePhoneForMatch(raw: string | null): string {
  const e164 = normalizePhoneForSms(raw);
  if (e164) return e164.replace(/\D/g, "");
  if (typeof raw !== "string") return "";
  return raw.replace(/\D/g, "");
}

// Security: Hone texts only +1 numbers, so an anonymous booking cannot send paid SMS abroad (SMS pumping).
export function isSupportedSmsDestination(e164: string): boolean {
  return /^\+1\d{10}$/.test(e164);
}
