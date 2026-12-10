import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isMissingFunction } from "@/lib/auth/invitation-choices";
import { safeLog } from "@/lib/logging/safe-log";

export const maxDuration = 60;

// Constraint: before 0447 the command is missing, so the route answers installed:false and writes nothing.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const { data, error } = await createAdminClient().rpc("expire_pending_invitations");
  if (error && isMissingFunction(error)) {
    safeLog.info?.(JSON.stringify({ event: "invitation_expiry_sweep_not_installed", timestamp: new Date().toISOString() }));
    return NextResponse.json({ ok: true, expired: 0, installed: false });
  }
  if (error) {
    safeLog.error(JSON.stringify({ event: "invitation_expiry_sweep_failed", timestamp: new Date().toISOString() }));
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  const expired = typeof data === "number" ? data : 0;
  safeLog.info?.(JSON.stringify({ event: "invitation_expiry_sweep", expired, timestamp: new Date().toISOString() }));
  return NextResponse.json({ ok: true, expired, installed: true });
}
