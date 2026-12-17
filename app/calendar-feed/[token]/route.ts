import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { studioIsSuspended } from "@/lib/studios/suspension";
import { buildIcsFeed, type IcsEvent } from "@/lib/booking/ical";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { hashCalendarFeedToken } from "@/lib/calendar-feed/token";
import { dbErrorCode } from "@/lib/logging/error-class";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FEED_WINDOW_DAYS = 30;

const GENERIC_DESCRIPTION =
  "Appointment scheduled in Hone. Open Hone for details.";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token: rawToken } = await params;
  const token = rawToken.replace(/\.ics$/i, "");
  if (!token || token.length < 16) {
    return new NextResponse("Not found", { status: 404 });
  }

  const tokenHash = hashCalendarFeedToken(token);
  const admin = createAdminClient();
  const { data: practitioner, error: pErr } = await admin
    .from("practitioners")
    .select("id, studio_id, active")
    .eq("calendar_feed_token_hash", tokenHash)
    .maybeSingle();
  if (pErr) {
    console.error(
      JSON.stringify({
        event: "calendar_feed_practitioner_lookup_error",
        code: dbErrorCode(pErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return new NextResponse("Not found", { status: 404 });
  }
  if (!practitioner || !practitioner.active) {
    return new NextResponse("Not found", { status: 404 });
  }

  // HON-83. A suspended studio's staff have no access, and this feed is read with the service
  // role, so it checks itself. `*` keeps the read working before 0554 adds the column. An
  // unreadable studio is not evidence of "active": it answers 404 like every other failure here.
  const { data: studioState, error: sErr } = await admin
    .from("studios")
    .select("*")
    .eq("id", practitioner.studio_id)
    .maybeSingle();
  if (sErr || !studioState || studioIsSuspended(studioState)) {
    return new NextResponse("Not found", { status: 404 });
  }

  const windowStart = new Date(
    Date.now() - FEED_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { data: rows, error: aErr } = await admin
    .from("appointments")
    .select("id, starts_at, ends_at")
    .eq("studio_id", practitioner.studio_id)
    .eq("practitioner_id", practitioner.id)
    .in("status", ["confirmed", "completed", "no_show"])
    .gte("starts_at", windowStart)
    .order("starts_at", { ascending: true });
  if (aErr) {
    console.error(
      JSON.stringify({
        event: "calendar_feed_appointments_lookup_error",
        code: dbErrorCode(aErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return new NextResponse("Not found", { status: 404 });
  }

  const studioAddress = (studioState as { address?: unknown }).address;
  const location = (typeof studioAddress === "string" ? studioAddress.trim() : "") || undefined;

  type Row = {
    id: string;
    starts_at: string;
    ends_at: string;
  };

  const appOrigin = getRequiredAppOrigin();
  const events: IcsEvent[] = ((rows ?? []) as Row[]).map((row) => {
    const description = `${GENERIC_DESCRIPTION}\nView in Hone: ${appOrigin}/calendar/${row.id}`;

    return {
      uid: row.id,
      start: new Date(row.starts_at),
      end: new Date(row.ends_at),
      summary: "Hone appointment",
      description,
      location,
    };
  });

  const body = buildIcsFeed(events);
  return new NextResponse(body, {
    status: 200,
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "cache-control":
        "private, no-store, max-age=0, must-revalidate",
    },
  });
}
