import "server-only";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { tzOffsetMinutes } from "@/lib/booking/tz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, max-age=0, must-revalidate",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
} as const;

function refuse(): NextResponse {
  return new NextResponse(null, { status: 404, headers: NO_STORE_HEADERS });
}

function timezoneProbe() {
  const zones = ["America/Vancouver", "America/Edmonton", "America/Winnipeg", "America/Toronto", "UTC"];
  const instants = ["2027-01-20T12:00:00.000Z", "2027-07-20T12:00:00.000Z"];
  return {
    icu: process.versions.icu ?? null,
    tzdata: process.versions.tz ?? null,
    samples: zones.flatMap((zone) =>
      instants.map((instant) => ({ zone, instant, offsetMinutes: tzOffsetMinutes(new Date(instant), zone) })),
    ),
  };
}

async function callerIsPlatformAdmin(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error) return false;
    return isAdmin(data.user);
  } catch {
    return false;
  }
}

// Security: every refusal is the same empty 404; never return version data or error text to a non-admin.
export async function GET(request: Request): Promise<NextResponse> {
  if (!(await callerIsPlatformAdmin())) return refuse();
  const probe = new URL(request.url).searchParams.get("probe");

  return NextResponse.json(
    {
      node: process.version,
      brotli: process.versions.brotli ?? null,
      env: process.env.VERCEL_ENV ?? null,
      deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null,
      region: process.env.VERCEL_REGION ?? null,
      commitSha: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
      observedAt: new Date().toISOString(),
      ...(probe === "timezone" ? { timezone: timezoneProbe() } : {}),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
