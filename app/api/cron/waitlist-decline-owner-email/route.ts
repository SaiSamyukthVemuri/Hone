import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { withJobRun } from "@/lib/ops/job-health/track";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { dispatchDeclineOwnerEmail } from "@/lib/waitlist/decline-owner-email";
import { DECLINE_OWNER_EMAIL_ROUTE_MAX_DURATION_SECONDS } from "@/lib/waitlist/decline-owner-email-gate";
import { runRetentionForCron } from "@/lib/waitlist/retention-run";

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  return withJobRun("waitlist-decline-owner-email", async () => {
    // Constraint: erasing overdue answers always runs, whatever the email flag says.
    const [retention, sweep] = await Promise.all([
      runRetentionForCron(),
      dispatchDeclineOwnerEmail({ admin: createAdminClient() }).then(
        (summary) => ({ summary }),
        (error: unknown) => ({ error }),
      ),
    ]);
    if ("error" in sweep) throw sweep.error;
    return NextResponse.json({ ok: true, ...sweep.summary, retention });
  });
}
