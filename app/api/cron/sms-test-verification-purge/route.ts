import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { rpcAcrossStackSignatures } from "@/lib/sms/stack-objects";

export const maxDuration = 30;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const r = await rpcAcrossStackSignatures(createAdminClient(), "purge_expired_studio_sms_test_verifications", [undefined]);
  if (!r.ok && r.notApplied) {
    console.log(JSON.stringify({ event: "sms_test_verification_purge_not_applied", timestamp: new Date().toISOString() }));
    return NextResponse.json({ ok: true, skipped: "not_applied" });
  }
  if (!r.ok || typeof r.data !== "number") {
    return NextResponse.json({ ok: false, error: "purge_failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, purged: r.data });
}
