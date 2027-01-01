import "server-only";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { utcInstantFromLocal } from "./tz";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Constraint: only the server turns typed studio time into an instant; a browser's zone rules can be stale.
export function typedStudioInstant(localDate: string, localTime: string, timeZone: string): Date | null {
  if (!isRealLocalDate(localDate) || !TIME_RE.test(localTime)) return null;
  return utcInstantFromLocal(localDate, localTime, timeZone);
}
