import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { withJobRun } from "@/lib/ops/job-health/track";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sweepStuckFeeAttempts } from "@/lib/billing/stuck-fee-sweep";
import { checkLostDisputes, checkPlatformFees } from "@/lib/billing/platform-fee-settlement";

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  return withJobRun("stuck-fee-sweep", async () => {
    const summary = await sweepStuckFeeAttempts({ admin: createAdminClient() });
    // Constraint: side by side, so a slow fee check never keeps the lost disputes out of the 60 seconds.
    const [platformFees, lostDisputes] = await Promise.all([checkPlatformFees(), checkLostDisputes()]);
    const healthy = !summary.read_failed && summary.alert_failed === 0 && !summary.truncated && platformFees.failed === 0 && lostDisputes.failed === 0;
    return NextResponse.json({ ok: healthy, ...summary, platform_fees: platformFees, lost_disputes: lostDisputes }, { status: healthy ? 200 : 500 });
  });
}
