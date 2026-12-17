const E164 = /^\+[1-9][0-9]{7,14}$/;

export function canonicalClaimPhoneNumber(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return E164.test(trimmed) ? trimmed : null;
}
