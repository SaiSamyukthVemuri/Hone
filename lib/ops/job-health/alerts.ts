import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert, type AlertSeverity } from "@/lib/ops/alerts";
import { createOwnershipLock, ownershipRedisFromEnv } from "@/lib/google-calendar/sync/upstash";
import { isProblem, type JobState, type ProblemState } from "./assess";
import { describeProblem } from "./describe";
import { ALL_JOBS, CRON_ROUTE_FAILED, jobPath, REMINDER_SCAN_INCOMPLETE, type JobDefinition, type JobKey, type ProblemKind } from "./jobs";

export const JOB_HEALTH_EVENT: Record<ProblemKind, string> = {
  not_running: "job_health_not_running",
  failing: "job_health_failing",
  behind: "job_health_behind",
};
const SEVERITY: Record<ProblemKind, AlertSeverity> = { not_running: "critical", failing: "warning", behind: "warning" };
const LOCK_KEY = "job_health:alerts:lock";
const ROUTE = "lib/ops/job-health/alerts:checkJobHealth";

const CLOSED_HERE = "Closed automatically.";

export type JobAlertRow = {
  id: string;
  event: string;
  route: string | null;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
  safe_details: { job?: unknown; reason?: unknown } | null;
};

export type JobStates = Record<JobKey, JobState>;

type CloseReason = "recovered" | "replaced" | "switched_off";

export type JobAlertPlan = {
  raise: { job: JobDefinition; state: ProblemState }[];
  close: { ids: string[]; job: JobDefinition; reason: CloseReason }[];
};

export const own = (job: JobDefinition, row: JobAlertRow) =>
  Object.values(JOB_HEALTH_EVENT).includes(row.event) && row.safe_details?.job === job.key;

export function alertFor(job: JobDefinition, state: ProblemState, rows: readonly JobAlertRow[]): JobAlertRow | null {
  const sinceMs = state.since === null ? -Infinity : Date.parse(state.since);
  return (
    rows.find((row) => {
      const mine = own(job, row) && row.event === JOB_HEALTH_EVENT[state.kind];
      const elsewhere =
        (job.raisedElsewhere[state.kind] ?? []).includes(row.event) &&
        (row.event !== CRON_ROUTE_FAILED || row.route === jobPath(job.key));
      const stillOpen = row.resolved_at === null && (mine || (elsewhere && (job.closesOnRecovery ?? []).includes(row.event)));
      // Constraint: only a person's close means the problem was seen, so an alert closed here never silences a new one.
      const closedHere = row.resolution_note?.startsWith(CLOSED_HERE) ?? false;
      return stillOpen || ((mine || elsewhere) && !closedHere && Date.parse(row.created_at) >= sinceMs);
    }) ?? null
  );
}

function lastingAlertsReplaced(job: JobDefinition, open: readonly JobAlertRow[]): JobAlertRow[] {
  const mildestFirst = job.closesOnRecovery ?? [];
  return open
    .filter((row) => mildestFirst.includes(row.event))
    .sort((a, b) => mildestFirst.indexOf(b.event) - mildestFirst.indexOf(a.event) || Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(1);
}

export function planJobAlerts(states: JobStates, rows: readonly JobAlertRow[]): JobAlertPlan {
  const plan: JobAlertPlan = { raise: [], close: [] };
  for (const job of ALL_JOBS) {
    const state = states[job.key];
    if (state.kind === "unreadable" || state.kind === "no_record" || state.kind === "running") continue;
    const open = rows.filter((row) => row.resolved_at === null);
    if (isProblem(state)) {
      if (!alertFor(job, state, rows)) plan.raise.push({ job, state });
      const replaced = [
        ...open.filter((row) => own(job, row) && row.event !== JOB_HEALTH_EVENT[state.kind]),
        ...lastingAlertsReplaced(job, open),
      ];
      if (replaced.length > 0) plan.close.push({ ids: replaced.map((row) => row.id), job, reason: "replaced" });
      continue;
    }
    // Constraint: a run with no count proves the job works, but not that its backlog cleared.
    const over = open.filter((row) =>
      own(job, row)
        ? state.kind !== "uncounted" || row.event !== JOB_HEALTH_EVENT.behind
        : state.kind === "ok" && (job.closesOnRecovery ?? []).includes(row.event),
    );
    if (over.length > 0) plan.close.push({ ids: over.map((row) => row.id), job, reason: state.kind === "off" ? "switched_off" : "recovered" });
  }
  return plan;
}

const COLUMNS = "id, event, route, created_at, resolved_at, resolution_note, safe_details";
const RUN_EVENTS = [CRON_ROUTE_FAILED, REMINDER_SCAN_INCOMPLETE];
const STATE_EVENTS = [
  ...new Set([
    ...Object.values(JOB_HEALTH_EVENT),
    ...ALL_JOBS.flatMap((job) => [...Object.values(job.raisedElsewhere).flat(), ...(job.closesOnRecovery ?? [])]),
  ]),
].filter((event) => !RUN_EVENTS.includes(event));

export async function readJobAlerts(nowMs: number): Promise<JobAlertRow[] | null> {
  try {
    const admin = createAdminClient();
    const [states, runs] = await Promise.all([
      admin.from("ops_alerts").select(COLUMNS).in("event", STATE_EVENTS).order("created_at", { ascending: false }).limit(500),
      admin
        .from("ops_alerts")
        .select(COLUMNS)
        .in("event", RUN_EVENTS)
        .in("route", ALL_JOBS.map((job) => jobPath(job.key)))
        .gte("created_at", new Date(nowMs - 3 * 86_400_000).toISOString())
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
    if (states.error || runs.error) return null;
    return [...(states.data ?? []), ...(runs.data ?? [])] as JobAlertRow[];
  } catch {
    return null;
  }
}

const CLOSE_NOTE: Record<CloseReason, (job: JobDefinition) => string> = {
  recovered: (job) => `${CLOSED_HERE} ${job.label} is working again.`,
  replaced: (job) => `${CLOSED_HERE} ${job.label} now has a different problem, with its own alert.`,
  switched_off: (job) => `${CLOSED_HERE} ${job.label} is switched off.`,
};

async function closeAlerts({ ids, job, reason }: JobAlertPlan["close"][number], nowMs: number): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("ops_alerts")
    .update({
      resolved_at: new Date(nowMs).toISOString(),
      resolution_note: CLOSE_NOTE[reason](job),
    })
    .in("id", ids)
    .is("resolved_at", null);
  if (error) throw new Error("job health alert could not be closed");
}

export async function applyJobAlertPlan(plan: JobAlertPlan, nowMs: number): Promise<void> {
  for (const { job, state } of plan.raise) {
    const { what, next } = describeProblem(job, state, nowMs);
    await recordOpsAlert({
      severity: SEVERITY[state.kind],
      event: JOB_HEALTH_EVENT[state.kind],
      message: `${job.label}: ${what} ${next}`,
      route: ROUTE,
      safeDetails: {
        job: job.key,
        problem: state.kind,
        since: state.since,
        checked_at: new Date(nowMs).toISOString(),
        ...(state.kind === "behind" && state.growth ? { left_before: state.growth.from, left_now: state.growth.to, runs: state.growth.runs } : {}),
      },
    });
  }
  for (const close of plan.close) await closeAlerts(close, nowMs);
}

export async function withAlertLock(work: () => Promise<void>): Promise<void> {
  const lock = createOwnershipLock(ownershipRedisFromEnv(), { ttlSeconds: 60 });
  const held = await lock.acquire(LOCK_KEY);
  if (!held.ok) return;
  try {
    await work();
  } finally {
    await lock.release(LOCK_KEY, held.token);
  }
}
