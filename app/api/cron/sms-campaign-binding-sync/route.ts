import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { campaignStatusReaderFor } from "@/lib/sms/provider";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { alertIfSameAccount, honeParentCredentials, legacyCredentials } from "@/lib/sms/twilio-account";

export const maxDuration = 120;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  await alertIfSameAccount();
  if (!legacyCredentials() && !honeParentCredentials()) {
    return NextResponse.json({ ok: true, skipped: "live_provisioning_not_armed" });
  }
  const summary = await syncCampaignBindings({ admin: createAdminClient(), readerFor: campaignStatusReaderFor });
  const healthy = !summary.read_failed && summary.failed === 0;
  return NextResponse.json({ ok: healthy, ...summary }, { status: healthy ? 200 : 500 });
}
