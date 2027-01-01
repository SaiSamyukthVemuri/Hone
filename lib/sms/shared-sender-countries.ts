export const SMS_SHARED_SENDER_COUNTRIES_ENV = "HONE_SMS_SHARED_SENDER_COUNTRIES";

export type SmsCountry = "CA" | "US";

export type SharedSenderCountries = { ok: true; countries: ReadonlySet<SmsCountry> } | { ok: false; reason: "malformed" };

const DEFAULT_COUNTRIES: ReadonlySet<SmsCountry> = new Set<SmsCountry>(["CA"]);

// Constraint: unset means Canada only; anything but CA/US refuses; US never widens studios or recipients.
export function parseSharedSenderCountries(raw: string | undefined): SharedSenderCountries {
  if (raw === undefined || raw.trim() === "") return { ok: true, countries: DEFAULT_COUNTRIES };
  const parts = raw.split(",").map((part) => part.trim().toUpperCase());
  if (parts.some((part) => part !== "CA" && part !== "US")) return { ok: false, reason: "malformed" };
  return { ok: true, countries: new Set(parts as SmsCountry[]) };
}

export function sharedSenderCountries(env: Record<string, string | undefined> = process.env): SharedSenderCountries {
  return parseSharedSenderCountries(env[SMS_SHARED_SENDER_COUNTRIES_ENV]);
}
