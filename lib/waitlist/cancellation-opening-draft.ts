import { localDateString, localDayOfWeek } from "@/lib/booking/tz";
import { WINDOW_DAYS_MAX, type InviteDraft } from "@/lib/waitlist/b4-invitation-draft";
import type { CancellationOpening } from "@/lib/waitlist/cancellation-opening";

export function openingInviteDraft(opening: CancellationOpening, timeZone: string, now: Date): InviteDraft | null {
  const start = opening.service?.starts[0]?.start;
  if (!opening.service || !start) return null;
  const today = localDateString(now, timeZone);
  const day = localDateString(new Date(start), timeZone);
  const windowDays = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000) + 1;
  if (windowDays < 1 || windowDays > WINDOW_DAYS_MAX) return null;
  return {
    serviceId: opening.service.id,
    windowDays,
    allowedWeekdays: [localDayOfWeek(new Date(start), timeZone)],
  };
}
