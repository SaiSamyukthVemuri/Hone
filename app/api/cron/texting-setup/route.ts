import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { sendTextingEmails } from "@/lib/email/send-texting-email";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { campaignStatusReaderFor } from "@/lib/sms/provider";
import { textingReminderCountries } from "@/lib/sms/setup-availability";
import { honeParentCredentials, legacyCredentials } from "@/lib/sms/twilio-account";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Constraint: numbers first, emails second, so a studio texts even when its email fails.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const armed = legacyCredentials() !== null || honeParentCredentials() !== null;
  const numbers = armed ? await syncCampaignBindings({ admin: createAdminClient(), readerFor: campaignStatusReaderFor, onlyWaiting: true }) : null;
  const emails = await sendTextingEmails({ studioId: null, reminders: textingReminderCountries() });
  const healthy = emails.ok && !numbers?.read_failed && !numbers?.failed;
  return NextResponse.json({ ok: healthy, numbers, emails }, { status: healthy ? 200 : 500 });
}
