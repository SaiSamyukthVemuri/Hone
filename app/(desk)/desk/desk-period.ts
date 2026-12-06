import { firstOfNextMonthString, firstOfPreviousMonthString, monthGridDates } from "@/lib/booking/month-grid";
import { addDays, startOfWeek } from "@/lib/booking/tz";
import type { DeskScheduleRow } from "@/lib/desk/read";

export type DeskView = "day" | "week" | "month";
/** `color` is undefined until the desk has been told it (booking options or a visit in the period), null when the practitioner set none. */
export type DeskPerson = { id: string; name: string; color: string | null | undefined };
export const UNASSIGNED = "unassigned";

export function deskDays(date: string, view: DeskView): string[] {
  if (view === "day") return [date];
  if (view === "month") return monthGridDates(date);
  const start = startOfWeek(date);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export function shiftDeskDate(date: string, view: DeskView, direction: -1 | 1): string {
  if (view === "month") return direction < 0 ? firstOfPreviousMonthString(date) : firstOfNextMonthString(date);
  return addDays(date, direction * (view === "week" ? 7 : 1));
}

export function deskHref(date: string, view: DeskView): string {
  return `/desk?date=${date}&view=${view}`;
}

export function deskDateLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

export function deskRoster(active: { id: string; name: string; color?: string | null }[], rows: DeskScheduleRow[]): DeskPerson[] {
  const people = new Map<string, DeskPerson>(active.map(p => [p.id, { ...p, color: p.color }]));
  for (const row of rows) {
    const id = row.practitionerId ?? UNASSIGNED;
    const person = people.get(id);
    if (!person) people.set(id, { id, name: row.practitionerName, color: row.practitionerColor });
    else if (!person.color) person.color = row.practitionerColor;
  }
  return [...people.values()];
}

// The approved Front Desk preview fills each appointment card with a light tint of its practitioner's colour (identity data, DESIGN.md LAW 10;
// never a status). Literal class names so Tailwind generates them. Text on the tint stays the regular foreground colour.
const CARD_TINT: Record<string, string> = {
  neutral: "bg-neutral-100 dark:bg-neutral-900", rose: "bg-rose-100 dark:bg-rose-950/60", amber: "bg-amber-100 dark:bg-amber-950/60",
  emerald: "bg-emerald-100 dark:bg-emerald-950/60", teal: "bg-teal-100 dark:bg-teal-950/60", sky: "bg-sky-100 dark:bg-sky-950/60",
  indigo: "bg-indigo-100 dark:bg-indigo-950/60", violet: "bg-violet-100 dark:bg-violet-950/60",
};
export function deskCardTint(token: string): string {
  return CARD_TINT[token] ?? CARD_TINT.neutral;
}

/** Booked time and count over the visits the receptionist is looking at (visible practitioners, not cancelled), each counted once. */
export function deskBookedTime(rows: DeskScheduleRow[]): { minutes: number; count: number } {
  const unique = new Map(rows.map(row => [row.appointmentId, row]));
  let minutes = 0;
  for (const row of unique.values()) minutes += row.durationMinutes ?? Math.max(0, Math.round((Date.parse(row.endsAt) - Date.parse(row.startsAt)) / 60_000));
  return { minutes, count: unique.size };
}
