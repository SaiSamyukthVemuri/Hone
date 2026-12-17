import { monitorCron } from "@/lib/ops/cron-monitor";
import { NextResponse } from "next/server";
import { handleWorkerRoute } from "@/lib/google-calendar/sync/worker-runtime";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";
import { checkRetentionHealthForCron } from "@/lib/waitlist/retention-run";
import { thrownErrorClass } from "@/lib/logging/error-class";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET(req: Request) {
  return monitorCron("calendar-sync", req, async () => {
    const { status, body } = await handleWorkerRoute(req);
    if (status !== 401) {
      try {
        await recordReminderSchedulerHealthAlert();
      } catch (healthErr) {
        console.error(
          JSON.stringify({
            event: "reminder_scheduler_health_check_threw",
            route: "/api/cron/calendar-sync",
            err_class: thrownErrorClass(healthErr),
            timestamp: new Date().toISOString(),
          }),
        );
      }
      await checkRetentionHealthForCron("/api/cron/calendar-sync");
    }
    return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  });
}
