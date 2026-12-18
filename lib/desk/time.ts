export function isUsableTimeZone(tz: string | null | undefined): boolean {
  if (typeof tz !== "string" || tz.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const CLOCK_FALLBACK_NOTICE =
  "This studio's clock could not be read, so times on this page are shown in UTC. Check them with the studio before relying on them.";

function format(iso: string, tz: string, opts: Intl.DateTimeFormatOptions): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz }).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(new Date(ms));
  }
}

export function formatStudioDateTime(iso: string, tz: string): string {
  return format(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatStudioTime(iso: string, tz: string): string {
  return format(iso, tz, { hour: "numeric", minute: "2-digit" });
}
