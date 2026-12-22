import "server-only";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";
import { alertFor, applyJobAlertPlan, own, planJobAlerts, readJobAlerts, withAlertLock, type JobAlertRow, type JobStates } from "./alerts";
import { assessDailyJob, assessReminders, isProblem, type JobState } from "./assess";
import { describeProblem } from "./describe";
import { ALL_JOBS, CRON_ROUTE_FAILED, DAILY_JOBS, jobPath, nextDailyRun, REMINDER_JOB, REMINDER_SCAN_INCOMPLETE, type JobDefinition, type JobKey } from "./jobs";
import { readJobStore, runLogConfigured, type JobStore } from "./run-log";
import { jobHealthAlertsOn } from "./switch";

export type JobHealthRow = {
  key: JobKey;
  label: string;
  does: string;
  state: JobState["kind"];
  what: string | null;
  next: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  waiting: JobDefinition["waiting"];
  left: number | null;
  history: number[];
  alertOpen: boolean;
};

export type JobHealthReport = {
  checkedAt: string;
  records: "ok" | "unreadable" | "not_set_up";
  alertsOn: boolean;
  jobs: JobHealthRow[];
};

function assessAll(store: JobStore | null, alerts: readonly JobAlertRow[] | null, nowMs: number): JobStates {
  const daily = DAILY_JOBS.map((job) => [job.key, store ? assessDailyJob(store.daily[job.key], nowMs) : { kind: "unreadable" }]);
  const runAlerts = (alerts ?? [])
    .filter((row) => row.route === jobPath(REMINDER_JOB.key) && [CRON_ROUTE_FAILED, REMINDER_SCAN_INCOMPLETE].includes(row.event))
    .map((row) => ({
      event: row.event,
      createdAt: row.created_at,
      reason: typeof row.safe_details?.reason === "string" ? row.safe_details.reason : null,
    }));
  let reminders: JobState = store ? assessReminders(store.reminderHeartbeat, runAlerts, nowMs) : { kind: "unreadable" };
  // Constraint: without the alert rows, quiet reminders cannot be told apart from failing ones.
  if (alerts === null && reminders.kind !== "ok") reminders = { kind: "unreadable" };
  return { ...Object.fromEntries(daily), [REMINDER_JOB.key]: reminders } as JobStates;
}

// Constraint: neither state is a problem on its own, and neither proves the job is working.
const UNPROVEN: Partial<Record<JobState["kind"], string>> = {
  running: "It has started. Check again in a few minutes to see how it went.",
  uncounted: "It ran, but the work it left could not be counted.",
};

function toRow(job: JobDefinition, state: JobState, store: JobStore | null, alerts: readonly JobAlertRow[] | null, nowMs: number): JobHealthRow {
  const evidence = store && job.key !== "appointment-reminders" ? store.daily[job.key] : null;
  const counted = (evidence?.runs ?? []).filter((run) => run.left !== null);
  const problem = isProblem(state) ? describeProblem(job, state, nowMs) : null;
  const openAlert = isProblem(state)
    ? [alertFor(job, state, alerts ?? [])].find((row) => row?.resolved_at === null)
    : alerts?.find((row) => row.resolved_at === null && own(job, row));
  return {
    key: job.key,
    label: job.label,
    does: job.does,
    state: state.kind,
    what: problem?.what ?? UNPROVEN[state.kind] ?? null,
    next: problem?.next ?? null,
    lastRunAt: evidence ? (evidence.runs[0]?.finishedAt ?? null) : job.key === "appointment-reminders" ? (store?.reminderHeartbeat?.at ?? null) : null,
    nextRunAt: nextDailyRun(job.schedule, nowMs),
    waiting: job.waiting,
    left: evidence?.runs[0]?.left ?? null,
    history: counted.map((run) => run.left as number).reverse(),
    alertOpen: openAlert !== undefined,
  };
}

export async function loadJobHealthReport(nowMs: number = Date.now()): Promise<JobHealthReport> {
  const [store, alerts] = await Promise.all([readJobStore(), readJobAlerts(nowMs)]);
  const states = assessAll(store, alerts, nowMs);
  return {
    checkedAt: new Date(nowMs).toISOString(),
    records: store ? "ok" : runLogConfigured() ? "unreadable" : "not_set_up",
    alertsOn: jobHealthAlertsOn(),
    jobs: ALL_JOBS.map((job) => toRow(job, states[job.key], store, alerts, nowMs)),
  };
}

export async function checkJobHealth(nowMs: number = Date.now()): Promise<void> {
  if (!jobHealthAlertsOn()) return;
  await withAlertLock(async () => {
    const [store, seen] = await Promise.all([readJobStore(), readJobAlerts(nowMs)]);
    // Constraint: records that cannot be read prove nothing, so no alert is raised or closed.
    if (!store || !seen) return;
    const states = assessAll(store, seen, nowMs);
    let alerts: JobAlertRow[] | null = seen;
    if (states[REMINDER_JOB.key].kind === "not_running") {
      // Constraint: quiet reminders already have their own alert, so it is raised here instead of a second one.
      await recordReminderSchedulerHealthAlert(nowMs);
      alerts = await readJobAlerts(nowMs);
    }
    if (alerts) await applyJobAlertPlan(planJobAlerts(states, alerts), nowMs);
  });
}
