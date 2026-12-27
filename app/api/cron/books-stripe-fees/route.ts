import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { checkAllStudios } from "@/lib/practice-finance/stripe-fee-check";
import { booksStripeFeesOn } from "@/lib/practice-finance/stripe-records";

export const maxDuration = 180;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!booksStripeFeesOn()) return NextResponse.json({ ok: true, off: true });
  const summary = await checkAllStudios({ deadline: Date.now() + 120_000 });
  const healthy = !summary.read_failed && summary.failed === 0 && summary.alert_failed === 0;
  return NextResponse.json({ ok: healthy, ...summary }, { status: healthy ? 200 : 500 });
}
