import caUsAreaCodes from "./ca-us-area-codes.json";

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

const CA_US_AREA_CODES: ReadonlySet<string> = new Set([...caUsAreaCodes.canada, ...caUsAreaCodes.unitedStates]);

const NANP_E164 = /^\+1([2-9]\d\d)[2-9]\d\d\d{4}$/;

// Security: texts go only to Canadian and US numbers, so a public form cannot buy SMS abroad (pumping).
export function isSupportedSmsDestination(e164: string): boolean {
  const match = NANP_E164.exec(e164);
  return match !== null && CA_US_AREA_CODES.has(match[1]);
}

const AREA_CODES_BY_COUNTRY = {
  CA: new Set<string>(caUsAreaCodes.canada),
  US: new Set<string>(caUsAreaCodes.unitedStates),
} as const;

export type SmsDestinationScope = ReadonlySet<keyof typeof AREA_CODES_BY_COUNTRY>;

export function isSmsDestinationInScope(e164: string, scope: SmsDestinationScope): boolean {
  const match = NANP_E164.exec(e164);
  if (match === null) return false;
  for (const country of scope) if (AREA_CODES_BY_COUNTRY[country].has(match[1])) return true;
  return false;
}

const US_AREA_CODES: ReadonlySet<string> = new Set(caUsAreaCodes.unitedStates);

export function isUsSmsNumber(e164: string): boolean {
  const match = NANP_E164.exec(e164);
  return match !== null && US_AREA_CODES.has(match[1]);
}

export function isTextablePhone(raw: string | null): boolean {
  const e164 = normalizePhoneForSms(raw);
  return e164 !== null && isSupportedSmsDestination(e164);
}

export const SMS_CA_US_ONLY = "Texts can go only to a Canadian or US mobile number.";
