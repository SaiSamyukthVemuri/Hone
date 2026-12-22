import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const NOTICE_STALL_EVENT = "subscription_notice_needs_review";

export async function alertStalledNoticeDrain(mode: "owners" | "test_inbox"): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("ops_alerts").select("id").eq("event", NOTICE_STALL_EVENT).is("resolved_at", null).limit(1);
    if (!error && Array.isArray(data) && data.length > 0) return;
    await recordOpsAlertDurably({
      severity: "critical",
      event: NOTICE_STALL_EVENT,
      message: "A subscription email was handed to the mail provider over 23 hours ago without a confirmed result, so no further subscription emails are sent until it is reconciled. Check the provider log before anyone retries.",
      route: "app/api/cron/subscription-emails",
      safeDetails: { mode },
    });
  } catch {
  }
}
