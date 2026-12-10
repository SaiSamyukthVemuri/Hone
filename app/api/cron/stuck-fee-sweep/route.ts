import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sweepStuckFeeAttempts } from "@/lib/billing/stuck-fee-sweep";
import { sweepStuckPaymentRefunds } from "@/lib/billing/stuck-refund-sweep";

export const maxDuration = 60;

type Health = { read_failed: boolean; alert_failed: number; truncated: boolean };
const healthy = (s: Health) => !s.read_failed && s.alert_failed === 0 && !s.truncated;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const summary = await sweepStuckFeeAttempts({ admin: createAdminClient() });
  const refunds = await sweepStuckPaymentRefunds({ admin: createAdminClient() });
  const ok = healthy(summary) && healthy(refunds);
  return NextResponse.json({ ok, ...summary, refunds }, { status: ok ? 200 : 500 });
}
