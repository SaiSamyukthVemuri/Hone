import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";

export function compactSummary(memory: AppointmentPrepMemory, timeZone?: string): string {
  const date = new Date(memory.startedAt);
  const dayText = (): string => {
    const opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
    if (!timeZone) return date.toLocaleDateString(undefined, opts);
    try {
      return new Intl.DateTimeFormat("en-US", { ...opts, timeZone }).format(date);
    } catch {
      return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(date);
    }
  };
  const parts: string[] = [Number.isNaN(date.getTime()) ? "Date not recorded" : dayText()];
  if (memory.modality) parts.push(memory.modality);
  if (memory.areaHeadline) parts.push(memory.areaHeadline);
  if (memory.totalMinutes != null) parts.push(`${memory.totalMinutes} min`);
  return parts.join(" · ");
}
