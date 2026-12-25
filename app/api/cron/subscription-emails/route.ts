import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { alertNoticeMayHaveArrived, alertStalledNoticeDrain, alertTaxNoticeFailed, noticeMayHaveArrived } from "@/lib/subscriptions/notice-stall-alert";
import { alertKeyRefusal } from "@/lib/subscriptions/key-refusal-alert";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import {
  deliverSubscriptionNotice,
  noticeBillingUrl,
  type Notice,
} from "@/lib/subscriptions/notice-email";
import { billingRuntimeEnabled, subscriptionTestInboxAllowed } from "@/lib/subscriptions/plans";
import { subscriptionNoticeMode } from "@/lib/subscriptions/notice-mode";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { drainStudioMessages, studioMailDeps } from "@/lib/email/send-studio-invitation";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) return new Response(null, { status: 401 });
  let welcomes = 0;
  try {
    welcomes = await drainStudioWelcomes(studioWelcomeDeps(createAdminClient(), getRequiredAppOrigin()));
  } catch {
  }
  try {
    await drainStudioMessages(studioMailDeps(createAdminClient(), getRequiredAppOrigin()));
  } catch {
  }
  if (!billingRuntimeEnabled(process.env)) return Response.json({ enabled: false, welcomes });
  let alerts = 0;
  try {
    const drain = drainPaidSignupAlertWith(createAdminClient());
    for (let count = 0; count < 10; count++) {
      const result = await drain(null);
      if (result === "none") break;
      if (result === "settled") alerts++;
    }
  } catch {
  }
  let appOrigin: string | null = null;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch {
  }
  const mode = subscriptionNoticeMode(appOrigin, process.env);
  if (mode.kind === "off") return Response.json({ enabled: false, alerts, welcomes });
  const toOwners = mode.kind === "owners";
  if (mode.kind === "test_inbox" && !subscriptionTestInboxAllowed(process.env, mode.recipient)) return Response.json({ enabled: false, alerts, welcomes });
  let accepted = 0;
  let failures = 0;
  try {
    const stripe = createBillingStripeClient(process.env);
    const db = createAdminClient();
    const claim = () =>
      mode.kind === "owners"
        ? db.rpc("claim_hone_owner_subscription_notice", {})
        : db.rpc("claim_hone_subscription_notice", { p_recipient: mode.recipient });
    const transport = getResendTransport();
    if (!transport) throw new Error("Mail unavailable");
    const origin = getRequiredAppOrigin();
    for (let count = 0; count < 20; count++) {
      const { data, error } = await claim();
      if (error) throw new Error("Claim failed");
      if (!data) break;
      if (data.needs_review) {
        await alertStalledNoticeDrain(toOwners ? "owners" : "test_inbox");
        throw new Error("Previous email delivery requires reconciliation");
      }
      const notice: Notice = data;
      const lease = { p_id: notice.id, p_lease: notice.lease };
      if (await noticeMayHaveArrived(notice.id)) continue;
      try {
        const sent = await deliverSubscriptionNotice(notice, {
          readInvoice: stripe.readNoticeInvoice,
          readNext: stripe.readRenewalPreview,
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
        await alertKeyRefusal(error, "/api/cron/subscription-emails");
        if (notice.kind === "tax_start" || notice.kind === "tax_address") await alertTaxNoticeFailed(notice.id, notice.kind);
      }
    }
  } catch {
    failures++;
  }
  return Response.json(
    { accepted, failures, alerts, welcomes },
    { status: failures ? 503 : 200 },
  );
}
