import { monitorCron } from "@/lib/ops/cron-monitor";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";
import { checkRetentionHealthForCron } from "@/lib/waitlist/retention-run";
import { runReconciliation } from "@/lib/google-calendar/sync/reconcile";
import {
  createReconcileObservability,
  createSupabaseReconcileStore,
  pruneMetricEvents,
} from "@/lib/google-calendar/sync/reconcile-store";
import {
  createUpstashReconcileCoordinator,
  createUpstashReconcileDeadAlertCoordinator,
  createUpstashReconcileLock,
} from "@/lib/google-calendar/sync/reconcile-lock";
import { createUpstashReconcileContinuationStore } from "@/lib/google-calendar/sync/reconcile-continuation";
import {
  finalHeartbeatOutcome,
  reconcileHeartbeatFromRun,
  recordReconcileRun,
  sweepCalendarDeadRowAlerts,
  type DeadRowSweepResult,
} from "@/lib/google-calendar/sync/reconcile-heartbeat";
import { thrownErrorClass } from "@/lib/logging/error-class";

const METRIC_RETENTION_DAYS = 30;
const METRIC_PRUNE_LIMIT = 1000;
const ROUTE_BUDGET_MS = 50_000;
const DEAD_ROW_PAGE_SIZE = 100;
const DEAD_ROW_MAX_STUDIOS = 500;

async function emitRouteSignal(severity: "info" | "warning", event: string, safeDetails: Record<string, unknown>): Promise<void> {
  try {
    await recordOpsAlert({ severity, event, message: `Google Calendar reconcile route: ${event}`, route: "/api/cron/calendar-reconcile", safeDetails });
  } catch {
  }
}

export async function GET(req: Request) {
  return monitorCron("calendar-reconcile", req, async () => {
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const startedAt = Date.now();
    const deadlineMs = startedAt + ROUTE_BUDGET_MS;
    try {
      const admin = createAdminClient();
      const store = createSupabaseReconcileStore(admin);
      const lock = createUpstashReconcileLock();
      const coordinator = createUpstashReconcileCoordinator();
      const continuation = createUpstashReconcileContinuationStore();
      const observability = createReconcileObservability(admin);

      const run = await runReconciliation({ store, lock, coordinator, continuation, observability, deadlineMs });

      if (run.coordinatorSkipped === "held") {
        await emitRouteSignal("info", "calendar_reconcile_skipped_held", { outcome: "skipped_held", coordinator: "main", duration_ms: Date.now() - startedAt });
        return NextResponse.json({ ok: true, outcome: "skipped_held", coordinator_skipped: "held" }, { status: 202 });
      }

      if (run.coordinatorSkipped === "unavailable") {
        await emitRouteSignal("warning", "calendar_reconcile_coordinator_unavailable", { outcome: "degraded", coordinator: "main", duration_ms: Date.now() - startedAt });
        return NextResponse.json({ ok: false, outcome: "degraded", coordinator_skipped: "unavailable" }, { status: 200 });
      }

      let metricsPruned = 0;
      try {
        const cutoff = new Date(startedAt - METRIC_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
        metricsPruned = await pruneMetricEvents(admin, cutoff, METRIC_PRUNE_LIMIT);
      } catch {
      }

      const deadAlertCoordinator = createUpstashReconcileDeadAlertCoordinator();
      const deadRows: DeadRowSweepResult = await sweepCalendarDeadRowAlerts(store, deadAlertCoordinator, {
        deadlineMs,
        pageSize: DEAD_ROW_PAGE_SIZE,
        maxStudios: DEAD_ROW_MAX_STUDIOS,
      });
      if (deadRows.outcome !== "completed") {
        const severity = deadRows.outcome === "skipped_held" || deadRows.outcome === "deferred" ? "info" : "warning";
        await emitRouteSignal(severity, "calendar_dead_alert_incomplete", {
          outcome: deadRows.outcome,
          coordinator: "dead_alert",
          coordinator_status: deadRows.coordinatorStatus,
          studios: deadRows.studios,
          alerted: deadRows.alerted,
          deduped: deadRows.deduped,
          deferred: deadRows.deferred,
          cursor_persist_failed: deadRows.cursorPersistFailed ?? false,
          error_class: deadRows.errorClass ?? null,
        });
      }

      const outcome = finalHeartbeatOutcome(run.outcome, deadRows.outcome);
      const completedAt = Date.now();
      await recordReconcileRun(
        reconcileHeartbeatFromRun(run, {
          at: new Date(completedAt).toISOString(),
          startedAt: new Date(startedAt).toISOString(),
          durationMs: completedAt - startedAt,
          outcome,
          deadRowDeferred: deadRows.outcome !== "completed",
        }),
      );

      return NextResponse.json({
        ok: outcome === "ok",
        outcome,
        duration_ms: completedAt - startedAt,
        coordinator_skipped: run.coordinatorSkipped,
        coordinator_lost: run.coordinatorLost,
        cursor_read_failed: run.cursorReadFailed,
        cursor_persist_failed: run.cursorPersistFailed,
        eligible_studios: run.eligibleStudios,
        studios_attempted: run.studiosAttempted,
        studios_completed: run.studiosCompleted,
        studios_truncated: run.studiosTruncated,
        studios_deferred: run.studiosDeferred,
        studios_skipped_held: run.studiosSkippedHeld,
        studios_skipped_unavailable: run.studiosSkippedUnavailable,
        studios_continuation_failed: run.studiosContinuationFailed,
        candidates: run.candidates,
        enqueued: run.enqueued,
        skipped: run.skipped,
        superseded: run.superseded,
        intent_verify_failed: run.intentVerifyFailed,
        errors: run.errors,
        by_class: run.byClass,
        metrics_pruned: metricsPruned,
        dead_row: {
          outcome: deadRows.outcome,
          coordinator_status: deadRows.coordinatorStatus,
          studios: deadRows.studios,
          alerted: deadRows.alerted,
          deduped: deadRows.deduped,
          deferred: deadRows.deferred,
          cursor: deadRows.cursor,
        },
      });
    } catch (err) {
      await recordOpsAlert({
        severity: "critical",
        event: "cron_route_failed",
        message: err instanceof Error ? err.message : String(err ?? "unknown error"),
        route: "/api/cron/calendar-reconcile",
        safeDetails: { duration_ms: Date.now() - startedAt },
      });
      try {
        await recordReconcileRun({
          at: new Date(Date.now()).toISOString(),
          startedAt: new Date(startedAt).toISOString(),
          outcome: "error",
          durationMs: Date.now() - startedAt,
          errorClass: err instanceof Error ? err.name : "unknown",
        });
      } catch {
      }
      return NextResponse.json({ ok: false, error: "cron_failed" }, { status: 500 });
    } finally {
      try {
        await recordReminderSchedulerHealthAlert();
      } catch (healthErr) {
        console.error(
          JSON.stringify({
            event: "reminder_scheduler_health_check_threw",
            route: "/api/cron/calendar-reconcile",
            err_class: thrownErrorClass(healthErr),
            timestamp: new Date().toISOString(),
          }),
        );
      }

      await checkRetentionHealthForCron("/api/cron/calendar-reconcile");
    }
  });
}
