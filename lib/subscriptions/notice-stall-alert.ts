import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const NOTICE_STALL_EVENT = "subscription_notice_needs_review";

export const NOTICE_UNCLEAR_EVENT = "subscription_notice_may_have_arrived";

export async function noticeMayHaveArrived(notice: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("ops_alerts").select("id").eq("event", NOTICE_UNCLEAR_EVENT).eq("safe_details->>notice", notice).limit(1);
    return !error && Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

export async function alertNoticeMayHaveArrived(notice: string, kind: string): Promise<void> {
  await recordOpsAlertDurably({
    severity: "critical",
    event: NOTICE_UNCLEAR_EVENT,
    message: "A subscription email may have arrived, but Hone has no confirmation: the mail provider refused the second try because it already knows the first. Hone does not try again. Look for the email in the provider log before anyone writes to the owner.",
    route: "app/api/cron/subscription-emails",
    safeDetails: { notice, kind },
    dedupeKey: notice,
  });
}

const NOT_SENT = {
  renewal: {
    event: "subscription_renewal_notice_failed",
    message: "The email before a Hone renewal could not be sent. Hone tries again every five minutes until the renewal. If this alert is still true close to the renewal, write to the owner before they are charged.",
  },
  tax: {
    event: "subscription_tax_notice_failed",
    message: "An email about tax on a Hone subscription could not be sent. Hone tries again every five minutes until the renewal. If this alert is still true close to the renewal, write to the owner: they must know before the first charge with tax.",
  },
  price_change: {
    event: "subscription_price_notice_failed",
    message: "The email about a new price of a Hone subscription could not be sent. Hone tries again every five minutes while 30 days are left. Do not change the price of this studio before its owner was told: after that, choose a later day.",
  },
} as const;

export async function alertRenewalNoticeFailed(notice: string, kind: string): Promise<void> {
  await recordOpsAlertDurably({
    severity: "critical",
    ...NOT_SENT[kind === "renewal" || kind === "price_change" ? kind : "tax"],
    route: "app/api/cron/subscription-emails",
    safeDetails: { notice, kind },
    dedupeKey: notice,
  });
}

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
