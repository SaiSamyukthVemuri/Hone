import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import type { ReconcileCoordinator, ReconcileRunResult, RunOutcome } from "./reconcile";
import { createHeartbeatKey } from "./upstash";

export const RECONCILE_STALE_AFTER_MINUTES = 60 * 25;

export type ReconcileOutcome = RunOutcome;

export type ReconcileHeartbeat = {
  at: string;
  startedAt?: string;
  outcome: ReconcileOutcome;
  durationMs?: number;
  eligibleStudios?: number;
  studiosAttempted?: number;
  studiosCompleted?: number;
  studiosTruncated?: number;
  studiosDeferred?: number;
  studiosSkippedHeld?: number;
  studiosSkippedUnavailable?: number;
  studiosContinuationFailed?: number;
  coordinatorSkipped?: "held" | "unavailable" | null;
  cursorReadFailed?: boolean;
  cursorPersistFailed?: boolean;
  intentVerifyFailed?: number;
  deadRowDeferred?: boolean;
  candidates?: number;
  enqueued?: number;
  skipped?: number;
  superseded?: number;
  errors?: number;
  byClass?: Record<string, number>;
  errorClass?: string;
};

export function reconcileHeartbeatFromRun(
  run: ReconcileRunResult,
  opts: { at: string; startedAt?: string; durationMs?: number; errorClass?: string; outcome?: ReconcileOutcome; deadRowDeferred?: boolean },
): ReconcileHeartbeat {
  return {
    at: opts.at,
    startedAt: opts.startedAt,
    outcome: opts.outcome ?? run.outcome,
    durationMs: opts.durationMs,
    eligibleStudios: run.eligibleStudios,
    studiosAttempted: run.studiosAttempted,
    studiosCompleted: run.studiosCompleted,
    studiosTruncated: run.studiosTruncated,
    studiosDeferred: run.studiosDeferred,
    studiosSkippedHeld: run.studiosSkippedHeld,
    studiosSkippedUnavailable: run.studiosSkippedUnavailable,
    studiosContinuationFailed: run.studiosContinuationFailed,
    coordinatorSkipped: run.coordinatorSkipped,
    cursorReadFailed: run.cursorReadFailed,
    cursorPersistFailed: run.cursorPersistFailed,
    intentVerifyFailed: run.intentVerifyFailed,
    deadRowDeferred: opts.deadRowDeferred,
    candidates: run.candidates,
    enqueued: run.enqueued,
    skipped: run.skipped,
    superseded: run.superseded,
    errors: run.errors,
    byClass: { ...run.byClass },
    ...(opts.errorClass ? { errorClass: opts.errorClass } : {}),
  };
}

export const RECONCILE_HEARTBEAT_KEY = "gcal_reconcile:last_run";
const heartbeat = createHeartbeatKey<ReconcileHeartbeat>(RECONCILE_HEARTBEAT_KEY, 60 * 60 * 24 * 7);
export const recordReconcileRun = heartbeat.record;
export const readReconcileHeartbeat = heartbeat.read;

export type ReconcileSchedulerStatus = {
  status: "healthy" | "degraded" | "error" | "stale" | "missing";
  lastRunAt: string | null;
  outcome: ReconcileOutcome | null;
  ageMinutes: number | null;
  staleAfterMinutes: number;
};

export function computeReconcileStatus(heartbeat: ReconcileHeartbeat | null, nowMs: number): ReconcileSchedulerStatus {
  const base = { staleAfterMinutes: RECONCILE_STALE_AFTER_MINUTES };
  const parsed = heartbeat?.at ? Date.parse(heartbeat.at) : NaN;
  if (Number.isNaN(parsed)) {
    return { status: "missing", lastRunAt: null, outcome: null, ageMinutes: null, ...base };
  }
  const ageMinutes = Math.max(0, Math.round((nowMs - parsed) / 60000));
  const outcome = heartbeat!.outcome ?? "ok";
  if (ageMinutes > RECONCILE_STALE_AFTER_MINUTES) {
    return { status: "stale", lastRunAt: heartbeat!.at, outcome, ageMinutes, ...base };
  }
  const status = outcome === "error" ? "error" : outcome === "degraded" ? "degraded" : "healthy";
  return { status, lastRunAt: heartbeat!.at, outcome, ageMinutes, ...base };
}

const STATUS_EVENT: Record<Exclude<ReconcileSchedulerStatus["status"], "healthy">, { event: string; severity: "warning" | "critical" }> = {
  error: { event: "calendar_reconcile_error", severity: "critical" },
  degraded: { event: "calendar_reconcile_degraded", severity: "warning" },
  stale: { event: "calendar_reconcile_stale", severity: "warning" },
  missing: { event: "calendar_reconcile_missing", severity: "critical" },
};

export type ReconcileAlertPlan =
  | { shouldAlert: false; reason: "healthy" | "deduped" }
  | { shouldAlert: true; event: string; severity: "warning" | "critical" };

export function decideReconcileAlert(status: ReconcileSchedulerStatus, hasUnresolvedAlertForEvent: boolean): ReconcileAlertPlan {
  if (status.status === "healthy") return { shouldAlert: false, reason: "healthy" };
  if (hasUnresolvedAlertForEvent) return { shouldAlert: false, reason: "deduped" };
  const map = STATUS_EVENT[status.status];
  return { shouldAlert: true, event: map.event, severity: map.severity };
}

export function reconcileAlertSafeDetails(status: ReconcileSchedulerStatus, nowMs: number): Record<string, unknown> {
  return {
    status: status.status,
    outcome: status.outcome,
    last_run_at: status.lastRunAt,
    age_minutes: status.ageMinutes,
    stale_after_minutes: status.staleAfterMinutes,
    checked_at: new Date(nowMs).toISOString(),
  };
}

export async function recordReconcileSchedulerHealthAlert(nowMs: number = Date.now()): Promise<{
  status: ReconcileSchedulerStatus["status"];
  alerted: boolean;
  deduped: boolean;
}> {
  const status = computeReconcileStatus(await readReconcileHeartbeat(), nowMs);
  if (status.status === "healthy") return { status: "healthy", alerted: false, deduped: false };
  const event = STATUS_EVENT[status.status].event;
  let hasUnresolved = false;
  try {
    const admin = createAdminClient();
    const { data } = await admin.from("ops_alerts").select("id").eq("event", event).is("resolved_at", null).limit(1);
    hasUnresolved = Boolean(data && data.length > 0);
  } catch {
    hasUnresolved = false;
  }
  const plan = decideReconcileAlert(status, hasUnresolved);
  if (!plan.shouldAlert) return { status: status.status, alerted: false, deduped: plan.reason === "deduped" };
  await recordOpsAlert({
    severity: plan.severity,
    event: plan.event,
    message: `The Google Calendar reconciliation sweep is ${status.status} (outcome=${status.outcome ?? "unknown"}).`,
    route: "lib/google-calendar/sync/reconcile-heartbeat:recordReconcileSchedulerHealthAlert",
    safeDetails: reconcileAlertSafeDetails(status, nowMs),
  });
  return { status: status.status, alerted: true, deduped: false };
}

export const DEAD_ROW_EVENT = "calendar_outbox_dead_rows";

export function decideDeadRowAlert(deadCount: number, hasUnresolvedAlert: boolean): { shouldAlert: boolean } {
  if (deadCount <= 0) return { shouldAlert: false };
  if (hasUnresolvedAlert) return { shouldAlert: false };
  return { shouldAlert: true };
}

export function deadRowAlertSafeDetails(studioId: string, deadCount: number, nowMs: number): Record<string, unknown> {
  return { studio_id: studioId, dead_count: deadCount, checked_at: new Date(nowMs).toISOString() };
}

export async function recordCalendarDeadRowAlert(
  studioId: string,
  deadCount: number,
  nowMs: number = Date.now(),
): Promise<{ alerted: boolean; deduped: boolean }> {
  try {
    if (deadCount <= 0) return { alerted: false, deduped: false };
    let hasUnresolved = false;
    try {
      const admin = createAdminClient();
      const { data } = await admin
        .from("ops_alerts")
        .select("id")
        .eq("event", DEAD_ROW_EVENT)
        .eq("studio_id", studioId)
        .is("resolved_at", null)
        .limit(1);
      hasUnresolved = Boolean(data && data.length > 0);
    } catch {
      hasUnresolved = false;
    }
    const plan = decideDeadRowAlert(deadCount, hasUnresolved);
    if (!plan.shouldAlert) return { alerted: false, deduped: hasUnresolved };
    await recordOpsAlert({
      severity: "warning",
      event: DEAD_ROW_EVENT,
      message: "Google Calendar outbound sync has terminal dead-lettered operations awaiting operator review.",
      studioId,
      route: "lib/google-calendar/sync/reconcile-heartbeat:recordCalendarDeadRowAlert",
      safeDetails: deadRowAlertSafeDetails(studioId, deadCount, nowMs),
    });
    return { alerted: true, deduped: false };
  } catch {
    return { alerted: false, deduped: false };
  }
}

export type DeadRowSweepOutcome = "completed" | "deferred" | "skipped_held" | "unavailable" | "error";
export type DeadRowSweepResult = {
  outcome: DeadRowSweepOutcome;
  coordinatorStatus: "ok" | "held" | "unavailable";
  studios: number;
  alerted: number;
  deduped: number;
  deferred: boolean;
  cursor: string | null;
  errorClass?: string;
  cursorPersistFailed?: boolean;
};

export async function sweepCalendarDeadRowAlerts(
  store: { pageStudiosWithDeadOutbox(afterStudioId: string | null, limit: number): Promise<{ studioId: string; deadCount: number }[]> },
  coordinator: ReconcileCoordinator,
  opts: { now?: () => number; deadlineMs?: number; pageSize?: number; maxStudios?: number } = {},
): Promise<DeadRowSweepResult> {
  const now = opts.now ?? Date.now;
  const deadlineMs = opts.deadlineMs ?? Number.POSITIVE_INFINITY;
  const pageSize = Math.max(1, Math.floor(opts.pageSize ?? 100));
  const maxStudios = Math.max(1, Math.floor(opts.maxStudios ?? 500));
  const empty = { studios: 0, alerted: 0, deduped: 0, deferred: false, cursor: null as string | null };

  const acq = await coordinator.acquire();
  if (!acq.ok) {
    return { ...empty, outcome: acq.reason === "held" ? "skipped_held" : "unavailable", coordinatorStatus: acq.reason };
  }
  const token = acq.token;
  try {
    const cur = await coordinator.readCursor();
    if (!cur.ok) {
      return { ...empty, outcome: "unavailable", coordinatorStatus: "unavailable" };
    }
    let after = cur.cursor;
    const tally = { studios: 0, alerted: 0, deduped: 0 };
    const budgetLeft = () => now() < deadlineMs && tally.studios < maxStudios;

    const drain = async (): Promise<"drained" | "deferred" | "cursor_persist_failed"> => {
      for (;;) {
        if (!budgetLeft() || !(await coordinator.renew(token))) return "deferred";
        const page = await store.pageStudiosWithDeadOutbox(after, pageSize);
        for (const r of page) {
          if (!budgetLeft()) return "deferred";
          const res = await recordCalendarDeadRowAlert(r.studioId, r.deadCount, now());
          if (res.alerted) tally.alerted++;
          if (res.deduped) tally.deduped++;
          tally.studios++;
          if (!(await coordinator.writeCursor(token, r.studioId))) return "cursor_persist_failed";
          after = r.studioId;
        }
        if (page.length < pageSize) return "drained";
      }
    };

    let stop: Awaited<ReturnType<typeof drain>>;
    try {
      stop = await drain();
    } catch (err) {
      return {
        outcome: "error",
        coordinatorStatus: "ok",
        ...tally,
        deferred: true,
        cursor: after,
        errorClass: err instanceof Error ? err.name : "unknown",
      };
    }

    if (stop === "cursor_persist_failed") {
      return { outcome: "error", coordinatorStatus: "ok", ...tally, deferred: true, cursor: after, cursorPersistFailed: true };
    }
    if (stop === "deferred") {
      return { outcome: "deferred", coordinatorStatus: "ok", ...tally, deferred: true, cursor: after };
    }
    const cleared = await coordinator.writeCursor(token, null);
    return cleared
      ? { outcome: "completed", coordinatorStatus: "ok", ...tally, deferred: false, cursor: null }
      : { outcome: "error", coordinatorStatus: "ok", ...tally, deferred: true, cursor: after, cursorPersistFailed: true };
  } finally {
    await coordinator.release(token);
  }
}

export function finalHeartbeatOutcome(runOutcome: RunOutcome, deadOutcome: DeadRowSweepOutcome): RunOutcome {
  if (runOutcome === "error") return "error";
  if (deadOutcome !== "completed") return "degraded";
  return runOutcome;
}
