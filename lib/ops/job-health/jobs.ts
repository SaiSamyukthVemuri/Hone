import {
  APPOINTMENT_REMINDER_CRON_SCHEDULE,
  MATERIALIZE_RECURRING_BREAKS_CRON_SCHEDULE,
} from "@/lib/cron/reminder-schedule";
import {
  CALENDAR_RECONCILE_CRON_SCHEDULE,
  CALENDAR_SYNC_CRON_SCHEDULE,
} from "@/lib/cron/calendar-cron-schedule";

export type ProblemKind = "not_running" | "failing" | "behind";

export type JobKey =
  | "appointment-reminders"
  | "sweep-note-drafts"
  | "drain-profile-photo-deletions"
  | "materialize-recurring-breaks"
  | "calendar-reconcile"
  | "calendar-sync"
  | "waitlist-decline-owner-email"
  | "stuck-fee-sweep"
  | "lead-alerts";

export type DailyJobKey = Exclude<JobKey, "appointment-reminders">;

export type JobDefinition<K extends JobKey = JobKey> = {
  key: K;
  label: string;
  does: string;
  schedule: string;
  waiting: { one: string; many: string; countsUpTo?: number } | null;
  // Constraint: other code already raises these for this job, so no second alert is raised.
  raisedElsewhere: Partial<Record<ProblemKind, readonly string[]>>;
  // Constraint: only alerts about a lasting state, mildest first; one failed run is never closed here.
  closesOnRecovery?: readonly string[];
};

// Constraint: the database function returns at most this many rows, so this count means "this many or more".
export const PHOTO_COUNT_LIMIT = 100;
export const CRON_ROUTE_FAILED = "cron_route_failed";
export const REMINDER_SCAN_INCOMPLETE = "reminder_scan_incomplete";
const REMINDER_SCHEDULER_EVENTS = [
  "reminder_scheduler_degraded",
  "reminder_scheduler_stale",
  "reminder_scheduler_missing",
] as const;

export const jobPath = (key: JobKey): string => `/api/cron/${key}`;

export const REMINDER_JOB: JobDefinition<"appointment-reminders"> = {
  key: "appointment-reminders",
  label: "Appointment reminders",
  does: "Sends the 24 hour and 2 hour reminders.",
  schedule: APPOINTMENT_REMINDER_CRON_SCHEDULE,
  waiting: null,
  raisedElsewhere: {
    not_running: REMINDER_SCHEDULER_EVENTS,
    failing: [CRON_ROUTE_FAILED, REMINDER_SCAN_INCOMPLETE],
    behind: [REMINDER_SCAN_INCOMPLETE],
  },
  closesOnRecovery: REMINDER_SCHEDULER_EVENTS,
};

export const DAILY_JOBS: readonly JobDefinition<DailyJobKey>[] = [
  {
    key: "sweep-note-drafts",
    label: "Note draft clean-up",
    does: "Deletes saved note drafts that have expired.",
    schedule: "0 4 * * *",
    waiting: null,
    raisedElsewhere: {},
  },
  {
    key: "drain-profile-photo-deletions",
    label: "Profile photo deletion",
    does: "Deletes profile photos that were replaced or removed.",
    schedule: "0 5 * * *",
    waiting: { one: "photo", many: "photos", countsUpTo: PHOTO_COUNT_LIMIT },
    raisedElsewhere: {},
  },
  {
    key: "materialize-recurring-breaks",
    label: "Recurring breaks",
    does: "Adds repeating breaks to the calendar for the months ahead.",
    schedule: MATERIALIZE_RECURRING_BREAKS_CRON_SCHEDULE,
    waiting: null,
    raisedElsewhere: { failing: [CRON_ROUTE_FAILED, "recurring_break_materialization_failures"] },
  },
  {
    key: "calendar-reconcile",
    label: "Google Calendar check",
    does: "Compares Hone with Google Calendar and queues what is missing.",
    schedule: CALENDAR_RECONCILE_CRON_SCHEDULE,
    waiting: { one: "studio", many: "studios" },
    raisedElsewhere: {
      failing: [CRON_ROUTE_FAILED, "calendar_reconcile_coordinator_unavailable", "calendar_dead_alert_incomplete"],
    },
  },
  {
    key: "calendar-sync",
    label: "Google Calendar sync",
    does: "Sends queued calendar changes to Google.",
    schedule: CALENDAR_SYNC_CRON_SCHEDULE,
    waiting: { one: "calendar change", many: "calendar changes" },
    raisedElsewhere: {
      failing: ["calendar_worker_route_failed", "calendar_worker_record_failed", "calendar_worker_degraded"],
    },
  },
  {
    key: "waitlist-decline-owner-email",
    label: "Waitlist answers",
    does: "Erases old waitlist answers and emails owners about new ones.",
    schedule: "0 10 * * *",
    waiting: { one: "item", many: "items" },
    raisedElsewhere: {
      not_running: ["waitlist_answers_erase_missed"],
      failing: ["waitlist_answers_erase_failed", "waitlist_retention_unavailable"],
      behind: ["waitlist_answers_erase_overdue"],
    },
  },
  {
    key: "stuck-fee-sweep",
    label: "Stuck fee check",
    does: "Looks for no-show and late fees that never finished.",
    schedule: "0 11 * * *",
    waiting: null,
    raisedElsewhere: { failing: ["stuck_fee_sweep_read_failed"] },
  },
  {
    key: "lead-alerts",
    label: "New lead emails",
    does: "Emails Hone about demo requests and early sign-ups.",
    schedule: "0 13 * * *",
    waiting: { one: "email", many: "emails" },
    raisedElsewhere: {},
  },
];

export const ALL_JOBS: readonly JobDefinition[] = [REMINDER_JOB, ...DAILY_JOBS];

export function nextDailyRun(schedule: string, nowMs: number): string | null {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(schedule);
  if (!m) return null;
  const now = new Date(nowMs);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(m[2]), Number(m[1]));
  return new Date(today > nowMs ? today : today + 86_400_000).toISOString();
}

export function unwatchedJobs(crons: readonly { path: string }[]): string[] {
  const watched = new Set(ALL_JOBS.map((job) => jobPath(job.key)));
  return crons.map((cron) => cron.path).filter((path) => !watched.has(path));
}
