import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import {
  deliverSubscriptionNotice,
  noticeBillingUrl,
  type Notice,
} from "@/lib/subscriptions/notice-email";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) return new Response(null, { status: 401 });
  // The ONE "Welcome to Hone" email per new studio (0430): a send the webhook or the admin create action could not settle is
  // retried here, for paid and operator-made studios alike, so it runs before the self-serve flag. Never throws.
  let welcomes = 0;
  try {
    welcomes = await drainStudioWelcomes(studioWelcomeDeps(createAdminClient(), getRequiredAppOrigin()));
  } catch {
    // Retried on the next run.
  }
  // This billing draft runs in a Stripe sandbox. Deliver only to the verified
  // owner whose address matches the private acceptance inbox configured here.
  if (!isSelfServeCheckoutEnabled(process.env)) return Response.json({ enabled: false, welcomes });
  // Paid studios whose ONE signup email (HON-84, 0413) the webhook could not settle: ask again. Never the owner inbox below.
  let alerts = 0;
  try {
    const drain = drainPaidSignupAlertWith(createAdminClient());
    for (let count = 0; count < 10; count++) {
      const result = await drain(null);
      if (result === "none") break;
      if (result === "settled") alerts++;
    }
  } catch {
    // Retried on the next run.
  }
  const recipient = process.env.HONE_BILLING_TEST_RECIPIENT?.trim();
  if (!recipient) return Response.json({ enabled: false, alerts, welcomes });
  let accepted = 0;
  let failures = 0;
  try {
    const stripe = createBillingStripeClient(process.env);
    const db = createAdminClient();
    const transport = getResendTransport();
    if (!transport) throw new Error("Mail unavailable");
    const origin = getRequiredAppOrigin();
    for (let count = 0; count < 20; count++) {
      const { data, error } = await db.rpc("claim_hone_subscription_notice", {
        p_recipient: recipient,
      });
      if (error) throw new Error("Claim failed");
      if (!data) break;
      if (data.needs_review) throw new Error("Previous email delivery requires reconciliation");
      const notice: Notice = data;
      const lease = { p_id: notice.id, p_lease: notice.lease };
      try {
        const sent = await deliverSubscriptionNotice(notice, {
          readInvoice: stripe.readNoticeInvoice,
          env: process.env,
          // #1878: per notice, so each email opens the studio it bills.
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
      } catch {
        failures++;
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
