import "server-only";
import { thrownErrorClass } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { runRetentionCleanup, ZERO_RETENTION_COUNTS, type RetentionRpcClient, type RetentionTick } from "@/lib/waitlist/retention-cleanup";
import { alertRetentionUnavailable, checkRetentionHealthAndAlert, raiseRetentionAlert } from "@/lib/waitlist/retention-health";

export type RetentionRunSummary =
  | { ok: true; skipped: "not_installed" }
  | { ok: true; calls: number; erasedAnswers: number; failedAnswers: number; purgeFailed: number; purgedEraseRecords: number; purgedOutbox: number; purgedRuns: number; remaining: number; stoppedEarly: boolean; partialFailure: boolean }
  | { ok: false; calls: number; erasedAnswers: number; failedAnswers: number; errorClass: string; failureRecorded: boolean };

export const RETENTION_RUN_ROUTE = "/api/cron/waitlist-decline-owner-email";

export async function runRetentionForCron(
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- the structural client cast keeps tsc from TS2589 (instantiation excessively deep)
  makeClient: () => RetentionRpcClient = () => createAdminClient() as unknown as RetentionRpcClient,
): Promise<RetentionRunSummary> {
  let tick: RetentionTick;
  try {
    tick = await runRetentionCleanup(makeClient());
  } catch (e) {
    tick = { ok: false, calls: 0, counts: { ...ZERO_RETENTION_COUNTS }, errorClass: "route_error", failureRecorded: false };
    console.error(JSON.stringify({ event: "waitlist_retention_run_threw", err_class: thrownErrorClass(e), timestamp: new Date().toISOString() }));
  }
  if (!tick.ok) {
    await raiseRetentionAlert(
      "failed",
      "The scheduled erase of overdue waitlist answers failed during its daily run.",
      { error_class: tick.errorClass, calls: tick.calls, erased_answers: tick.counts.erasedAnswers, failure_recorded: tick.failureRecorded },
      RETENTION_RUN_ROUTE,
    );
    return { ok: false, calls: tick.calls, erasedAnswers: tick.counts.erasedAnswers, failedAnswers: tick.counts.failedAnswers, errorClass: tick.errorClass, failureRecorded: tick.failureRecorded };
  }
  if ("skipped" in tick) {
    await alertRetentionUnavailable("not_installed", RETENTION_RUN_ROUTE);
    return tick;
  }
  if (tick.partialFailure) {
    await raiseRetentionAlert(
      "failed",
      `The scheduled erase of overdue waitlist answers finished with failures: ${tick.counts.failedAnswers} answers could not be erased and ${tick.counts.purgeFailed} clean-up steps failed.`,
      { last_outcome: "partial_failure", failed_answers: tick.counts.failedAnswers, purge_failed: tick.counts.purgeFailed, erased_answers: tick.counts.erasedAnswers, calls: tick.calls },
      RETENTION_RUN_ROUTE,
    );
  }
  return {
    ok: true,
    calls: tick.calls,
    erasedAnswers: tick.counts.erasedAnswers,
    failedAnswers: tick.counts.failedAnswers,
    purgeFailed: tick.counts.purgeFailed,
    partialFailure: tick.partialFailure,
    purgedEraseRecords: tick.counts.purgedEraseRecords,
    purgedOutbox: tick.counts.purgedOutbox,
    purgedRuns: tick.counts.purgedRuns,
    remaining: tick.remaining,
    stoppedEarly: tick.stoppedEarly,
  };
}

export async function checkRetentionHealthForCron(route: string): Promise<void> {
  try {
    await checkRetentionHealthAndAlert(route);
  } catch (e) {
    console.error(JSON.stringify({ event: "waitlist_retention_health_check_threw", route, err_class: thrownErrorClass(e), timestamp: new Date().toISOString() }));
  }
}
