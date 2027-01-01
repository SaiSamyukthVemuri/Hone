import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { alertNumbersWithoutPlan } from "@/lib/sms/number-without-plan-alert";
import { readTextingCosts } from "@/lib/sms/texting-costs";
import { campaignStatusReaderFor } from "@/lib/sms/provider";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { alertIfSameAccount, honeParentCredentials, legacyCredentials } from "@/lib/sms/twilio-account";

export const maxDuration = 120;
const COST_BUDGET_MS = 30_000;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  await alertIfSameAccount();
  if (!legacyCredentials() && !honeParentCredentials()) {
    return NextResponse.json({ ok: true, skipped: "live_provisioning_not_armed" });
  }
  const admin = createAdminClient();
  const summary = await syncCampaignBindings({ admin, readerFor: campaignStatusReaderFor });
  const costs = honeParentCredentials() ? await readTextingCosts(admin, COST_BUDGET_MS) : null;
  const numbers = honeParentCredentials() ? await alertNumbersWithoutPlan(admin) : null;
  const healthy = !summary.read_failed && summary.failed === 0 && costs?.ok !== false && numbers?.ok !== false;
  return NextResponse.json({ ok: healthy, ...summary, ...(costs ? { costs } : {}), ...(numbers ? { numbers } : {}) }, { status: healthy ? 200 : 500 });
}
