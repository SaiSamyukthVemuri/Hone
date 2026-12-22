import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { drainProfilePhotos } from "@/lib/portal/profile-photo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  if (process.env.HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED !== "true") {
    return NextResponse.json({ ok: true, skipped: true });
  }
  try {
    const result = await drainProfilePhotos();
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
