export type ReferralSourceValue =
  | "google"
  | "instagram"
  | "friend_or_referral"
  | "existing_client"
  | "studio_website"
  | "other"
  | "prefer_not_to_say";

export const REFERRAL_SOURCE_OPTIONS: ReadonlyArray<{
  value: ReferralSourceValue;
  label: string;
}> = [
  { value: "google", label: "Google" },
  { value: "instagram", label: "Instagram" },
  { value: "friend_or_referral", label: "Friend or referral" },
  { value: "existing_client", label: "Existing client" },
  { value: "studio_website", label: "Studio website" },
  { value: "other", label: "Other" },
  { value: "prefer_not_to_say", label: "Prefer not to say" },
];

const VALUE_SET = new Set<string>(
  REFERRAL_SOURCE_OPTIONS.map((o) => o.value),
);

export function parseReferralSource(
  raw: unknown,
): ReferralSourceValue | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new Error("Invalid referral source.");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!VALUE_SET.has(trimmed)) {
    throw new Error("Invalid referral source.");
  }
  return trimmed as ReferralSourceValue;
}

export function referralSourceLabel(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const option = REFERRAL_SOURCE_OPTIONS.find((o) => o.value === value);
  return option ? option.label : value;
}
