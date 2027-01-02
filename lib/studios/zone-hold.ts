// Constraint: temporary (HON-268): production PostgreSQL 17.6 has old clock rules for exactly these zones.
const HELD_TIMEZONES: ReadonlySet<string> = new Set([
  "America/Vancouver", "Canada/Pacific",
  "America/Edmonton", "America/Yellowknife", "America/Inuvik", "Canada/Mountain",
  "America/Winnipeg", "America/Rainy_River", "Canada/Central",
  "Africa/Casablanca", "Africa/El_Aaiun",
]);

const NEW_STUDIOS_FROM = Date.parse("2027-01-02T00:00:00Z");

export const ZONE_HOLD_MESSAGE = "Vancouver, Edmonton and Winnipeg time aren’t available for new studios yet.";
export const ZONE_HOLD_OWNER_MESSAGE = `${ZONE_HOLD_MESSAGE} Please contact Hone before you choose another timezone.`;

export function isHeldTimezone(timezone: string): boolean {
  return HELD_TIMEZONES.has(timezone);
}

export function isNewStudio(studio: { created_at?: string | null }): boolean {
  return Date.parse(studio.created_at ?? "") >= NEW_STUDIOS_FROM;
}

export function withoutHeldTimezones(timezones: readonly string[], keep?: string | null): string[] {
  return timezones.filter((timezone) => timezone === keep || !isHeldTimezone(timezone));
}

export function explainsZoneHold(offered: readonly string[]): boolean {
  return offered.includes("America/Toronto") && !offered.includes("America/Vancouver");
}
