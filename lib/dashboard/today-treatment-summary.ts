import { formatInZone } from "@/lib/booking/tz";
import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";

export function compactSummary(memory: AppointmentPrepMemory, timeZone?: string): string {
  const date = new Date(memory.startedAt);
  const dayText = (): string => {
    const opts = { year: "numeric", month: "short", day: "numeric" } as const;
    if (!timeZone) return date.toLocaleDateString(undefined, opts);
    try {
      return formatInZone(date, timeZone, "en-US", opts);
    } catch {
      return formatInZone(date, "UTC", "en-US", opts);
    }
  };
  const parts: string[] = [Number.isNaN(date.getTime()) ? "Date not recorded" : dayText()];
  if (memory.modality) parts.push(memory.modality);
  if (memory.areaHeadline) parts.push(memory.areaHeadline);
  if (memory.totalMinutes != null) parts.push(`${memory.totalMinutes} min`);
  return parts.join(" · ");
}
