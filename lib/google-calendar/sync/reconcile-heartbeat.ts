import "server-only";
import { Redis } from "@upstash/redis";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import type { ReconcileCoordinator, ReconcileRunResult, RunOutcome } from "./reconcile";

const HEARTBEAT_KEY = "gcal_reconcile:last_run";
const HEARTBEAT_TTL_SECONDS = 60 * 60 * 24 * 7;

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

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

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

export async function recordReconcileRun(heartbeat: ReconcileHeartbeat): Promise<void> {
  try {
    const redis = getRedis();
    if (!redis) return;
    await redis.set(HEARTBEAT_KEY, heartbeat, { ex: HEARTBEAT_TTL_SECONDS });
  } catch {
    // A heartbeat write must never break the reconcile run.
  }
}

export async function readReconcileHeartbeat(): Promise<ReconcileHeartbeat | null> {
  try {
    const redis = getRedis();
    if (!redis) return null;
    const raw = await redis.get<ReconcileHeartbeat | string>(HEARTBEAT_KEY);
    if (!raw) return null;
    const hb = typeof raw === "string" ? (JSON.parse(raw) as ReconcileHeartbeat) : raw;
    return hb && typeof hb.at === "string" ? hb : null;
  } catch {
    return null;
  }
}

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
    let studios = 0;
    let alerted = 0;
    let deduped = 0;
    let deferred = false;
    let lastProcessed: string | null = cur.cursor;
    let cursorPersistFailed = false;

    try {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (now() >= deadlineMs || studios >= maxStudios) {
          deferred = true;
          break;
        }
        if (!(await coordinator.renew(token))) {
          deferred = true;
          break;
        }
        const page = await store.pageStudiosWithDeadOutbox(after, pageSize);
        if (page.length === 0) break;
        let broke = false;
        for (const r of page) {
          if (now() >= deadlineMs || studios >= maxStudios) {
            deferred = true;
            broke = true;
            break;
          }
          const res = await recordCalendarDeadRowAlert(r.studioId, r.deadCount, now());
          if (res.alerted) alerted++;
          if (res.deduped) deduped++;
          studios++;
          if (!(await coordinator.writeCursor(token, r.studioId))) {
            cursorPersistFailed = true;
            broke = true;
            break;
          }
          after = r.studioId;
          lastProcessed = r.studioId;
        }
        if (broke) break;
        if (page.length < pageSize) break;
      }
    } catch (err) {
      return {
        outcome: "error",
        coordinatorStatus: "ok",
        studios,
        alerted,
        deduped,
        deferred: true,
        cursor: lastProcessed,
        errorClass: err instanceof Error ? err.name : "unknown",
      };
    }

    if (cursorPersistFailed) {
      return { outcome: "error", coordinatorStatus: "ok", studios, alerted, deduped, deferred: true, cursor: lastProcessed, cursorPersistFailed: true };
    }
    if (deferred) {
      return { outcome: "deferred", coordinatorStatus: "ok", studios, alerted, deduped, deferred: true, cursor: lastProcessed };
    }
    const cleared = await coordinator.writeCursor(token, null);
    return cleared
      ? { outcome: "completed", coordinatorStatus: "ok", studios, alerted, deduped, deferred: false, cursor: null }
      : { outcome: "error", coordinatorStatus: "ok", studios, alerted, deduped, deferred: true, cursor: lastProcessed, cursorPersistFailed: true };
  } finally {
    await coordinator.release(token);
  }
}

export function finalHeartbeatOutcome(runOutcome: RunOutcome, deadOutcome: DeadRowSweepOutcome): RunOutcome {
  if (runOutcome === "error") return "error";
  if (deadOutcome !== "completed") return "degraded";
  return runOutcome;
}
