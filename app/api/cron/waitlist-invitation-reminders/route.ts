import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { runWaitlistInvitationReminderSweep } from "@/lib/waitlist/client-notices";

export const maxDuration = 60;

// Constraint: not scheduled in vercel.json; scheduling it is part of the activation decision.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const summary = await runWaitlistInvitationReminderSweep();
  return NextResponse.json({ ok: true, ...summary });
}
