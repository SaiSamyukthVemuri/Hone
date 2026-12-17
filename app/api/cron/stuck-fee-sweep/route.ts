import { monitorCron } from "@/lib/ops/cron-monitor";
import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sweepStuckFeeAttempts } from "@/lib/billing/stuck-fee-sweep";

export const maxDuration = 60;

export async function GET(req: Request) {
  return monitorCron("stuck-fee-sweep", req, async () => {
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    const summary = await sweepStuckFeeAttempts({ admin: createAdminClient() });
    const healthy = !summary.read_failed && summary.alert_failed === 0 && !summary.truncated;
    return NextResponse.json({ ok: healthy, ...summary }, { status: healthy ? 200 : 500 });
  });
}
