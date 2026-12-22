import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { withJobRun } from "@/lib/ops/job-health/track";
import { drainProfilePhotos } from "@/lib/portal/profile-photo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Constraint: 46 seconds of deletions, then up to 13 to record the run.
export const maxDuration = 90;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return withJobRun("drain-profile-photo-deletions", async () => {
    if (process.env.HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED !== "true") {
      return NextResponse.json({ ok: true, skipped: true });
    }
    try {
      const result = await drainProfilePhotos();
      return NextResponse.json(result, { status: result.ok ? 200 : 500 });
    } catch {
      return NextResponse.json({ ok: false }, { status: 500 });
    }
  });
}
