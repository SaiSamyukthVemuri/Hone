import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { liveProvisioningArmed, twilioCampaignStatusReader } from "@/lib/sms/provider";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!liveProvisioningArmed()) {
    return NextResponse.json({ ok: true, skipped: "live_provisioning_not_armed" });
  }
  const summary = await syncCampaignBindings({ admin: createAdminClient(), provider: twilioCampaignStatusReader });
  const healthy = !summary.read_failed && summary.failed === 0;
  return NextResponse.json({ ok: healthy, ...summary }, { status: healthy ? 200 : 500 });
}
