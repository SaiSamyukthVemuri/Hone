import type { StudioAvailabilityDefault, StudioAvailabilityOverride, StudioTimedBlock } from "@/lib/types/database";
import type {
  AppointmentWithPractitionerColor,
  RecurringBreakOccurrenceWithRule,
} from "@/lib/booking/queries";
import { localDateString } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { liveScopedRows } from "@/lib/calendar/block-scope";
import { resolvePractitionerDayAvailability, resolvePractitionerOwnHours } from "@/lib/calendar/day-availability";

// HON-48 team day view: one column per working practitioner for one studio-local
// date. Pure and display only. It partitions rows the calendar page ALREADY
// loaded with its existing studio-scoped reads; it runs no query, so it cannot
// widen which schedules a viewer sees, and it never authorizes a booking.

export type TeamDayPractitioner = {
  id: string;
  display_name: string;
  color: string | null;
};

export type TeamDayColumn = {
  // The practitioner the column belongs to. Rows whose practitioner is not in
  // the active census get a column of their own rather than being dropped or
  // folded into someone else's; null is the column for appointments with no
  // practitioner at all (rows from before practitioner capacity).
  practitionerId: string | null;
  name: string;
  headerBgClass: string;
  headerTextClass: string;
  colorLabel: string;
  // False for a practitioner outside the active census (inactive or removed)
  // who still holds appointments on this date.
  active: boolean;
  appts: AppointmentWithPractitionerColor[];
  timedBlocks: StudioTimedBlock[];
  recurringBreaks: RecurringBreakOccurrenceWithRule[];
  // The window BOOKING uses for this practitioner (capacity OFF: the studio's).
  // Drives the neutral unavailable tint, so the tint never says a time is
  // closed or open where booking says otherwise.
  availability: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
  closedDay: boolean;
  // HON-48: the hours shown in the header and the colour band. With individual
  // hours ON (capacity or the owner's switch) these are the practitioner's own:
  // their personal row when one applies, else the studio's (source "studio",
  // labelled so), and they are the booking window too. With individual hours
  // OFF (5 Dec) they are the studio's hours that actually apply: saved personal
  // hours and days off are dormant and are not shown as if they applied. They
  // return when individual hours are turned back on.
  hours: {
    window: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
    source: "own" | "studio";
  };
  // True when the hours shown differ from the window booking uses. Since the
  // hours shown are the booking window in both modes (5 Dec), this stays false;
  // it is kept as a guard so a future divergence is labelled, never silent.
  bookingFollowsStudioHours: boolean;
  // Capacity OFF: this practitioner's own blocks and breaks. Booking does not
  // apply them (0137 writes no reservation), so they are drawn apart from
  // `timedBlocks`/`recurringBreaks` and never as unavailable time.
  unenforcedTimedBlocks: StudioTimedBlock[];
  unenforcedRecurringBreaks: RecurringBreakOccurrenceWithRule[];
};

export type TeamDay = {
  columns: TeamDayColumn[];
  // Active practitioners who are off all day and hold no appointment. They
  // get no column; the page names them so nobody looks absent by accident.
  notWorking: Array<{ practitionerId: string; name: string }>;
};

type ScopedDefault = StudioAvailabilityDefault & { practitioner_id?: string | null };
type ScopedOverride = StudioAvailabilityOverride & { practitioner_id?: string | null };

export function buildTeamDay(args: {
  date: string;
  dayOfWeek: number;
  tz: string;
  // Active, same-studio practitioners in display order.
  practitioners: ReadonlyArray<TeamDayPractitioner>;
  appointments: ReadonlyArray<AppointmentWithPractitionerColor>;
  timedBlocks: ReadonlyArray<StudioTimedBlock>;
  recurringBreaks: ReadonlyArray<RecurringBreakOccurrenceWithRule>;
  defaults: ReadonlyArray<ScopedDefault>;
  overrides: ReadonlyArray<ScopedOverride>;
  // Capacity OFF: booking reads studio-wide rows only (slots.ts). The column
  // still shows each practitioner's own hours and blocks, apart from that.
  capacityEnabled: boolean;
  // 0417: whether each practitioner's OWN hours apply (capacity OR the owner's
  // practitioner-hours switch). Defaults to capacityEnabled.
  hoursEnabled?: boolean;
}): TeamDay {
  const { date, dayOfWeek, tz } = args;
  const hoursOn = args.hoursEnabled ?? args.capacityEnabled;
  const onDate = (iso: string) => localDateString(new Date(iso), tz) === date;
  // Same display rule as the week grid: cancelled appointments free their slot
  // and are hidden; confirmed, completed and no-show stay visible.
  const appts = args.appointments.filter((a) => a.status !== "cancelled" && onDate(a.starts_at));
  // Capacity OFF draws studio-wide blocks and breaks only (see liveScopedRows).
  const timedBlocks = liveScopedRows(args.capacityEnabled, args.timedBlocks).filter((b) => onDate(b.starts_at));
  const recurringBreaks = liveScopedRows(args.capacityEnabled, args.recurringBreaks).filter((b) => onDate(b.starts_at));
  // ...and the scoped ones booking ignores while capacity is off, shown apart.
  const unenforcedBlocks = args.capacityEnabled ? [] : args.timedBlocks.filter((b) => b.practitioner_id != null && onDate(b.starts_at));
  const unenforcedBreaks = args.capacityEnabled ? [] : args.recurringBreaks.filter((b) => b.practitioner_id != null && onDate(b.starts_at));

  // A NULL practitioner_id block or break is studio-wide: it applies to every
  // column. A scoped one belongs to its own practitioner's column only.
  const forPractitioner = <T extends { practitioner_id: string | null }>(rows: T[], id: string | null) =>
    rows.filter((row) => row.practitioner_id == null || row.practitioner_id === id);

  const column = (
    id: string | null,
    name: string,
    color: string | null | undefined,
    active: boolean,
  ): TeamDayColumn => {
    const palette = resolvePractitionerColor(color);
    const window = active && id != null
      ? resolvePractitionerDayAvailability({ date, dayOfWeek, defaults: args.defaults, overrides: args.overrides, practitionerId: id, capacityEnabled: hoursOn })
      : { availability: null, closedDay: false };
    const hours = active && id != null
      ? hoursOn
        ? resolvePractitionerOwnHours({ date, dayOfWeek, defaults: args.defaults, overrides: args.overrides, practitionerId: id })
        : { window: window.availability, source: "studio" as const }
      : { window: null, source: "studio" as const };
    const sameWindow = (a: typeof hours.window, b: typeof window.availability) =>
      a === null || b === null
        ? a === b
        : a.isOpen === b.isOpen && (!a.isOpen || (a.openTime === b.openTime && a.closeTime === b.closeTime));
    return {
      practitionerId: id,
      name,
      headerBgClass: palette.bg,
      headerTextClass: palette.text,
      colorLabel: palette.label,
      active,
      appts: appts.filter((a) => a.practitioner_id === id),
      timedBlocks: forPractitioner(timedBlocks, id),
      recurringBreaks: forPractitioner(recurringBreaks, id),
      availability: window.availability,
      closedDay: window.closedDay,
      hours,
      bookingFollowsStudioHours: hours.window !== null && !sameWindow(hours.window, window.availability),
      unenforcedTimedBlocks: unenforcedBlocks.filter((b) => b.practitioner_id === id),
      unenforcedRecurringBreaks: unenforcedBreaks.filter((b) => b.practitioner_id === id),
    };
  };

  const columns: TeamDayColumn[] = [];
  const notWorking: TeamDay["notWorking"] = [];
  const listed = new Set<string>();
  for (const p of args.practitioners) {
    if (listed.has(p.id)) continue;
    listed.add(p.id);
    const name = p.display_name?.trim() || "Practitioner";
    const c = column(p.id, name, p.color, true);
    // Unknown hours (no row applies) still get a column: never hide someone
    // because their schedule was not configured. Open by their own hours OR by
    // the window booking uses keeps the column, so capacity OFF never hides
    // someone booking would book, nor someone whose own hours say they work.
    const open = (w: TeamDayColumn["availability"]) => w === null || w.isOpen;
    const working = open(c.availability) || open(c.hours.window) || c.appts.length > 0;
    if (working) columns.push(c);
    else notWorking.push({ practitionerId: p.id, name });
  }

  // Appointments held by someone outside the active census stay visible, one
  // column per such practitioner, named from the appointment's own join.
  const extra = new Map<string, { name: string; color: string | null }>();
  for (const a of appts) {
    if (a.practitioner_id == null || listed.has(a.practitioner_id) || extra.has(a.practitioner_id)) continue;
    extra.set(a.practitioner_id, {
      name: a.practitioner?.display_name?.trim() || "Former practitioner",
      color: a.practitioner?.color ?? null,
    });
  }
  for (const [id, p] of extra) columns.push(column(id, p.name, p.color, false));
  if (appts.some((a) => a.practitioner_id == null)) {
    columns.push(column(null, "Unassigned", null, false));
  }

  return { columns, notWorking };
}

// Who may create from a team-day column, capacity on or off: an owner books any
// active practitioner (the drawer starts on the column's practitioner and the
// create action assigns them in both modes); a member's booking is always their
// own, so only their own column offers it. Until HON-48 offered Day to a
// capacity-off studio with several practitioners (4 Dec), capacity off let every
// active column create (Insurance S2), which was only reachable with one column;
// with several, a member's click in a colleague's column would have booked the
// member into their own column. The week grid is unchanged.
export function teamColumnAllowsCreate(args: {
  active: boolean;
  isOwner: boolean;
  columnPractitionerId: string | null;
  viewerPractitionerId: string;
}): boolean {
  if (!args.active) return false;
  return args.isOwner || args.columnPractitionerId === args.viewerPractitionerId;
}
