import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    disabled: true,
    reason:
      "Auto no-show is intentionally disabled. Use the practitioner-initiated " +
      "Mark no-show action on the appointment detail page, which calls the " +
      "mark_appointment_no_show RPC and respects ends_at.",
    scanned: 0,
    marked: 0,
    followups_sent: 0,
  });
}
