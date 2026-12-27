import { NextResponse } from "next/server";
import { POST as inboundText } from "@/app/api/twilio/inbound-sms/route";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { recoverInboundTexts } from "@/lib/sms/inbound-recovery";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
const BUDGET_MS = 40_000;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const origin = process.env.TWILIO_WEBHOOK_BASE_URL?.replace(/\/+$/, "") || new URL(req.url).origin;
  const run = await recoverInboundTexts(createAdminClient(), { deliver: inboundText, origin, budgetMs: BUDGET_MS });
  if (run.notApplied) return NextResponse.json({ ok: true, skipped: "not_applied" });
  return NextResponse.json(run, { status: run.ok ? 200 : 500 });
}
