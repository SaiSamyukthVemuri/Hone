// Constraint: temporary (HON-268): production PostgreSQL 17.6 has old clock rules for exactly these zones.
const HELD_TIMEZONES: ReadonlySet<string> = new Set([
  "America/Vancouver", "Canada/Pacific",
  "America/Edmonton", "America/Yellowknife", "America/Inuvik", "Canada/Mountain",
  "America/Winnipeg", "America/Rainy_River", "Canada/Central",
  "Africa/Casablanca", "Africa/El_Aaiun",
].map((timezone) => timezone.toLowerCase()));

export const ZONE_HOLD_MESSAGE = "Vancouver, Edmonton, Winnipeg and Morocco time can’t be chosen yet.";
export const ZONE_HOLD_OWNER_MESSAGE = `${ZONE_HOLD_MESSAGE} If your studio is there, please contact Hone before you choose another timezone.`;

export function isHeldTimezone(timezone: string): boolean {
  return HELD_TIMEZONES.has(timezone.toLowerCase());
}

export function withoutHeldTimezones(timezones: readonly string[], keep?: string | null): string[] {
  return timezones.filter((timezone) => timezone === keep || !isHeldTimezone(timezone));
}

export function explainsZoneHold(offered: readonly string[]): boolean {
  return offered.includes("America/Toronto") && ["America/Vancouver", "America/Edmonton", "America/Winnipeg"].some((timezone) => !offered.includes(timezone));
}
