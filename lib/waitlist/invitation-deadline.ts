export const INVITATION_EXPIRY_TIMEZONE = "UTC";

export function invitationExpiryLabel(
  expiresAt: Date,
  studioTimezone?: string | null,
): string {
  let timezone = studioTimezone?.trim() || INVITATION_EXPIRY_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    timezone = INVITATION_EXPIRY_TIMEZONE;
  }
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(expiresAt);
  return timezone === INVITATION_EXPIRY_TIMEZONE ? label : `${label} (${timezone})`;
}

export function invitationSmsDeadlineLabel(expiresAt: Date, studioTimezone?: string | null): string {
  let timezone = studioTimezone?.trim() || INVITATION_EXPIRY_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    timezone = INVITATION_EXPIRY_TIMEZONE;
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(expiresAt);
}
