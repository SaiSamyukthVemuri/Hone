import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";

// HON-93 / 0429 (privacy addendum G): purges the owner test-number verifications an hour past their start, on a clock as well as by each
// new start. CRON_SECRET bearer, same as the other cron routes. One service_role command; it answers a count and nothing else.
export const maxDuration = 30;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const { data, error } = await createAdminClient().rpc("purge_expired_studio_sms_test_verifications");
  if (error || typeof data !== "number") {
    return NextResponse.json({ ok: false, error: "purge_failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, purged: data });
}
