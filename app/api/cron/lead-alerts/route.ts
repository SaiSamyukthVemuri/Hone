import { withCronMonitor } from "@/lib/ops/cron-monitor";
import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { sweepPlatformLeadAlerts } from "@/lib/platform-leads/alert-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function runCron(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const summary = await sweepPlatformLeadAlerts();
  return NextResponse.json(summary, { status: summary.ok ? 200 : 500 });
}

export const GET = withCronMonitor("lead-alerts", runCron);
