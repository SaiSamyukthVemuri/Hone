import "server-only";
import * as Sentry from "@sentry/nextjs";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { APPOINTMENT_REMINDER_CRON_SCHEDULE } from "@/lib/cron/reminder-schedule";
import { sentryCronMonitorsOn } from "@/lib/ops/monitoring-flags";

type CronMonitor = { schedule: string; checkinMargin: number; maxRuntime: number; failureIssueThreshold: number };
const daily = (schedule: string): CronMonitor => ({ schedule, checkinMargin: 5, maxRuntime: 5, failureIssueThreshold: 1 });

export const CRON_MONITORS = {
  "appointment-reminders": { schedule: APPOINTMENT_REMINDER_CRON_SCHEDULE, checkinMargin: 5, maxRuntime: 2, failureIssueThreshold: 2 },
  "materialize-recurring-breaks": daily("0 8 * * *"),
  "calendar-reconcile": daily("0 9 * * *"),
  "calendar-sync": daily("30 9 * * *"),
  "waitlist-decline-owner-email": daily("0 10 * * *"),
  "stuck-fee-sweep": daily("0 11 * * *"),
  "sweep-note-drafts": daily("0 4 * * *"),
  "lead-alerts": daily("0 13 * * *"),
} as const satisfies Record<string, CronMonitor>;
export type CronMonitorSlug = keyof typeof CRON_MONITORS;

async function reportsFailure(response: Response): Promise<boolean> {
  if (!response.headers.get("content-type")?.includes("application/json")) return false;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === false;
  } catch {
    return false;
  }
}

export async function monitorCron(slug: CronMonitorSlug, req: Request, run: () => Promise<Response>): Promise<Response> {
    if (!sentryCronMonitorsOn() || !isAuthorizedCronRequest(req)) return run();
    const monitor: CronMonitor = CRON_MONITORS[slug];
    const config = {
      schedule: { type: "crontab" as const, value: monitor.schedule },
      checkinMargin: monitor.checkinMargin,
      maxRuntime: monitor.maxRuntime,
      timezone: "UTC",
      failureIssueThreshold: monitor.failureIssueThreshold,
      recoveryThreshold: 1,
    };
    const startedAt = Date.now();
    let checkInId: string | null = null;
    try { checkInId = Sentry.captureCheckIn({ monitorSlug: slug, status: "in_progress" }, config); } catch { checkInId = null; }
    let status: "ok" | "error" = "error";
    try {
      const response = await run();
      status = response.status < 400 && !(await reportsFailure(response)) ? "ok" : "error";
      return response;
    } finally {
      try {
        if (checkInId) Sentry.captureCheckIn({ monitorSlug: slug, status, checkInId, duration: Math.round(Date.now() - startedAt) / 1000 }, config);
        await Sentry.flush(2000);
      } catch { }
    }
}
