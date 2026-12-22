import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { withJobRun } from "@/lib/ops/job-health/track";
import { sweepPlatformLeadAlerts } from "@/lib/platform-leads/alert-delivery";
import { sweepOwedSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import { CRON_DEADLINE_MARGIN_MS } from "@/lib/platform-alerts/signup-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  return withJobRun("lead-alerts", async () => {
    const deadlineMs = Date.now() + maxDuration * 1000 - CRON_DEADLINE_MARGIN_MS;
    const summary = await sweepPlatformLeadAlerts();
    const signups = await sweepOwedSignupAlerts(deadlineMs);
    return NextResponse.json({ ...summary, signups }, { status: summary.ok ? 200 : 500 });
  });
}
