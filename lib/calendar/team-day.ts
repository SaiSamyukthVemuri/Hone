import type { StudioAvailabilityDefault, StudioAvailabilityOverride, StudioTimedBlock } from "@/lib/types/database";
import type {
  AppointmentWithPractitionerColor,
  RecurringBreakOccurrenceWithRule,
} from "@/lib/booking/queries";
import { localDateString } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { liveScopedRows } from "@/lib/calendar/block-scope";
import { resolvePractitionerDayAvailability, resolvePractitionerOwnHours } from "@/lib/calendar/day-availability";

export type TeamDayPractitioner = {
  id: string;
  display_name: string;
  color: string | null;
};

export type TeamDayColumn = {
  practitionerId: string | null;
  name: string;
  headerBgClass: string;
  headerTextClass: string;
  colorLabel: string;
  active: boolean;
  appts: AppointmentWithPractitionerColor[];
  timedBlocks: StudioTimedBlock[];
  recurringBreaks: RecurringBreakOccurrenceWithRule[];
  availability: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
  closedDay: boolean;
  hours: {
    window: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
    source: "own" | "studio";
  };
  bookingFollowsStudioHours: boolean;
  unenforcedTimedBlocks: StudioTimedBlock[];
  unenforcedRecurringBreaks: RecurringBreakOccurrenceWithRule[];
};

export type TeamDay = {
  columns: TeamDayColumn[];
  notWorking: Array<{ practitionerId: string; name: string }>;
};

type ScopedDefault = StudioAvailabilityDefault & { practitioner_id?: string | null };
type ScopedOverride = StudioAvailabilityOverride & { practitioner_id?: string | null };

export function buildTeamDay(args: {
  date: string;
  dayOfWeek: number;
  tz: string;
  practitioners: ReadonlyArray<TeamDayPractitioner>;
  appointments: ReadonlyArray<AppointmentWithPractitionerColor>;
  timedBlocks: ReadonlyArray<StudioTimedBlock>;
  recurringBreaks: ReadonlyArray<RecurringBreakOccurrenceWithRule>;
  defaults: ReadonlyArray<ScopedDefault>;
  overrides: ReadonlyArray<ScopedOverride>;
  capacityEnabled: boolean;
  hoursEnabled?: boolean;
}): TeamDay {
  const { date, dayOfWeek, tz } = args;
  const hoursOn = args.hoursEnabled ?? args.capacityEnabled;
  const onDate = (iso: string) => localDateString(new Date(iso), tz) === date;
  const appts = args.appointments.filter((a) => a.status !== "cancelled" && onDate(a.starts_at));
  const timedBlocks = liveScopedRows(args.capacityEnabled, args.timedBlocks).filter((b) => onDate(b.starts_at));
  const recurringBreaks = liveScopedRows(args.capacityEnabled, args.recurringBreaks).filter((b) => onDate(b.starts_at));
  const unenforcedBlocks = args.capacityEnabled ? [] : args.timedBlocks.filter((b) => b.practitioner_id != null && onDate(b.starts_at));
  const unenforcedBreaks = args.capacityEnabled ? [] : args.recurringBreaks.filter((b) => b.practitioner_id != null && onDate(b.starts_at));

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
    const open = (w: TeamDayColumn["availability"]) => w === null || w.isOpen;
    const working = open(c.availability) || open(c.hours.window) || c.appts.length > 0;
    if (working) columns.push(c);
    else notWorking.push({ practitionerId: p.id, name });
  }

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

export function teamColumnAllowsCreate(args: {
  active: boolean;
  isOwner: boolean;
  columnPractitionerId: string | null;
  viewerPractitionerId: string;
}): boolean {
  if (!args.active) return false;
  return args.isOwner || args.columnPractitionerId === args.viewerPractitionerId;
}
