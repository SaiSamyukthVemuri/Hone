import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "./billing-client";
import { alertKeyRefusal } from "./key-refusal-alert";
import { deliverSubscriptionNotice, noticeBillingUrl, type Notice } from "./notice-email";
import { subscriptionNoticeMode, type SubscriptionNoticeMode } from "./notice-mode";
import { alertNoticeMayHaveArrived, alertRenewalNoticeFailed, alertStalledNoticeDrain, noticeMayHaveArrived } from "./notice-stall-alert";
import { subscriptionTestInboxAllowed } from "./plans";

export type NoticeReceiver = Exclude<SubscriptionNoticeMode, { kind: "off" }>;

export function noticeReceiver(env: Readonly<Record<string, string | undefined>>): NoticeReceiver | null {
  let origin: string | null = null;
  try {
    origin = getRequiredAppOrigin();
  } catch {
  }
  const mode = subscriptionNoticeMode(origin, env);
  if (mode.kind === "off") return null;
  return mode.kind === "test_inbox" && !subscriptionTestInboxAllowed(env, mode.recipient) ? null : mode;
}

// Constraint: the database leases each email to one caller, so the webhook and the job never both send it.
export async function sendDueNotices(to: NoticeReceiver, limit: number, purchase?: string): Promise<{ accepted: number; failures: number }> {
  let accepted = 0;
  let failures = 0;
  const route = purchase ? "/api/billing/webhook" : "/api/cron/subscription-emails";
  try {
    const stripe = createBillingStripeClient(process.env);
    const db = createAdminClient();
    const claim = () => {
      if (purchase) return db.rpc("claim_hone_purchase_notice", { p_attempt: purchase, p_recipient: to.kind === "owners" ? null : to.recipient });
      return to.kind === "owners"
        ? db.rpc("claim_hone_owner_subscription_notice", {})
        : db.rpc("claim_hone_subscription_notice", { p_recipient: to.recipient });
    };
    const transport = getResendTransport();
    if (!transport) throw new Error("Mail unavailable");
    const origin = getRequiredAppOrigin();
    for (let count = 0; count < limit; count++) {
      const { data, error } = await claim();
      if (error) throw new Error("Claim failed");
      if (!data) break;
      if (data.needs_review) {
        await alertStalledNoticeDrain(to.kind);
        throw new Error("Previous email delivery requires reconciliation");
      }
      const notice: Notice = data;
      const lease = { p_id: notice.id, p_lease: notice.lease };
      if (await noticeMayHaveArrived(notice.id)) continue;
      try {
        const sent = await deliverSubscriptionNotice(notice, {
          readInvoice: stripe.readNoticeInvoice,
          readNext: stripe.readRenewalPreview,
          readCard: async (customer, subscription) => (await stripe.billingProfile(customer, subscription)).card,
          hasTaxPlace: stripe.hasTaxPlace,
          env: process.env,
          billingUrl: noticeBillingUrl(origin, notice.studio_id),
          from: FROM_ADDRESS,
          async authorize(hash) {
            const result = await db.rpc("authorize_hone_subscription_notice", {
              ...lease,
              p_recipient: notice.recipient,
              p_hash: hash,
              p_deadline: notice.deadline,
            });
            if (result.error) throw new Error("Authorization failed");
            return result.data === true;
          },
          send: (payload, key) =>
            transport.emails.send(payload, { idempotencyKey: key }),
          async finish() {
            const result = await db.rpc(
              "finish_hone_subscription_notice",
              lease,
            );
            return !result.error && result.data === true;
          },
        });
        if (sent === "accepted") accepted++;
        if (sent === "unclear") {
          failures++;
          await alertNoticeMayHaveArrived(notice.id, notice.kind);
        }
      } catch (error) {
        failures++;
        await alertKeyRefusal(error, route);
        if (notice.kind === "tax_start" || notice.kind === "tax_address" || notice.kind === "renewal" || notice.kind === "price_change") await alertRenewalNoticeFailed(notice.id, notice.kind);
      }
    }
  } catch {
    failures++;
  }
  return { accepted, failures };
}

// Constraint: the webhook's answer to Stripe never depends on an email; what is not sent now waits for the job.
export async function sendPurchaseNotices(purchases: Iterable<string>): Promise<void> {
  const to = noticeReceiver(process.env);
  if (!to) return;
  for (const purchase of purchases) await sendDueNotices(to, 3, purchase);
}
