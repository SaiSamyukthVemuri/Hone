import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { withJobRun } from "@/lib/ops/job-health/track";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sweepStuckFeeAttempts } from "@/lib/billing/stuck-fee-sweep";

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  return withJobRun("stuck-fee-sweep", async () => {
    const summary = await sweepStuckFeeAttempts({ admin: createAdminClient() });
    const healthy = !summary.read_failed && summary.alert_failed === 0 && !summary.truncated;
    return NextResponse.json({ ok: healthy, ...summary }, { status: healthy ? 200 : 500 });
  });
}
