import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import { alertAfterBillingApply, type BillingOperatorAlert } from "@/lib/subscriptions/paid-studio-alert";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import { reconcileVoidedRenewals, type RenewalRow, type RenewalVoidScope } from "@/lib/subscriptions/renewal-voids";
import { drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { getRequiredAppOrigin } from "@/lib/app-origin";

export const dynamic = "force-dynamic";

const OPERATOR_ALERT_MESSAGES: Record<BillingOperatorAlert["event"], string> = {
  paid_invoice_refused_for_operator:
    "A paid Hone subscription invoice was refused. Look at the customer in Stripe first: if this invoice belongs to an ended subscription and a newer one is active, Stripe sent an old event again and nothing is wrong, so do not refund it. Otherwise review the subscription; cancel and refund it if it is not wanted.",
  paid_invoice_unrecognized_for_operator:
    "A paid Hone subscription invoice has a price, currency or total Hone does not recognise and was not applied. Review it in Stripe.",
  paid_invoice_not_applied_for_operator:
    "A paid Hone subscription invoice was not applied. If it is the studio's first invoice and the studio is open, Stripe sent an old event again and nothing is wrong. Otherwise Hone may not have recorded it and the studio can be paused: review the invoice in Stripe. The reason is in the details.",
  failed_renewal_refused_for_operator:
    "A failed renewal of a Hone subscription was refused, so no unpaid warning or lock follows. If that invoice was paid since, or the subscription ended, nothing is wrong. Otherwise review the subscription in Stripe.",
  paid_signup_held_for_operator:
    "A paid Hone signup is on hold: the buyer has paid and has no studio. Resolve it within three days by linking a studio, creating a new one, or releasing the purchase after a refund.",
};

function recordBillingOperatorAlert(alert: BillingOperatorAlert): Promise<boolean> {
  return recordOpsAlertDurably({
    severity: "critical",
    event: alert.event,
    message: OPERATOR_ALERT_MESSAGES[alert.event],
    stripeEventId: alert.stripeEventId,
    route: "/api/billing/webhook",
    safeDetails: alert.details,
    dedupeKey: alert.event === "paid_signup_held_for_operator" ? alert.details.attempt_id
      : "reason" in alert.details ? `${alert.details.invoice_id}:${alert.details.reason}` : alert.details.invoice_id,
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!billingRuntimeEnabled(process.env))
    return new Response(null, { status: 404 });
  if (!process.env.HONE_BILLING_WEBHOOK_SECRET)
    return new Response(null, { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response(null, { status: 400 });
  try {
    const billing = createBillingStripeClient(process.env);
    const reconcileVoids = (scope: RenewalVoidScope) => {
      const admin = createAdminClient();
      return reconcileVoidedRenewals(scope, {
        readRenewals: async (attempt) => {
          const { data, error } = await admin.rpc("read_hone_renewal_invoices_to_reconcile", { p_attempt: attempt });
          if (error || !Array.isArray(data)) throw new Error("billing_store_unavailable");
          return data as RenewalRow[];
        },
        readInvoice: (id) => billing.readInvoice(id),
        recordVoided: async (command) => {
          const { data, error } = await admin.rpc("record_hone_renewal_invoice_voided", command);
          if (error || typeof data !== "string") throw new Error("billing_store_unavailable");
          return data;
        },
        recordWrittenOff: async (command) => {
          const { data, error } = await admin.rpc("record_hone_renewal_invoice_written_off", command);
          if (error || typeof data !== "string") throw new Error("billing_store_unavailable");
          return data;
        },
        alert: (alert) => recordOpsAlertDurably({
          severity: "critical",
          event: alert.event,
          message: "A paid Hone studio is still locked by an older renewal invoice Stripe marked uncollectible. Review it in Stripe.",
          stripeEventId: alert.stripeEventId,
          route: "/api/billing/webhook",
          safeDetails: alert.details,
          dedupeKey: alert.details.invoice_id,
        }),
      });
    };
    const status = await acceptBillingInvoice(
      await request.text(),
      signature,
      billing,
      process.env,
      async (command) => {
        const admin = createAdminClient();
        const apply = async (c: PaidInvoiceCommand) => {
          const { data, error } = await (c.p_restart
            ? admin.rpc("apply_hone_restart_invoice", c)
            : admin.rpc("apply_hone_billing_invoice", c));
          if (error) throw new Error("billing_store_unavailable");
          return data;
        };
        const data = await apply(command);
        // Constraint: no table read is granted (0387); 0481 never re-decides, so a new event id only reports state.
        await alertAfterBillingApply(command, data, (attempt) => drainPaidSignupAlertWith(admin)(attempt), recordBillingOperatorAlert,
          () => apply({ ...command, p_event: `${command.p_event}:held-check:${randomUUID()}` }));
        if (command.p_kind === "initial_paid" && !command.p_restart && data === "provisioned") {
          try {
            await drainStudioWelcomes(studioWelcomeDeps(admin, getRequiredAppOrigin()), 3);
          } catch {
          }
        }
        return data;
      },
      {
        recordCancellation: async (command) => {
          const { data, error } = await createAdminClient().rpc("record_hone_subscription_ended", command);
          if (error) throw new Error("billing_store_unavailable");
          return data === true;
        },
        recordSchedule: async (command) => {
          const { data, error } = await createAdminClient().rpc("record_hone_cancel_schedule", command);
          if (error) throw new Error("billing_store_unavailable");
          return data === true;
        },
        reportUnrecognized: recordBillingOperatorAlert,
        reconcileVoids,
      },
    );
    return new Response(null, { status });
  } catch (error) {
    const missingAtStripe =
      error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing";
    if (!missingAtStripe) return new Response(null, { status: 503 });
    console.error(
      JSON.stringify({
        event: "billing_webhook_object_missing",
        detail: { code: "resource_missing" },
        timestamp: new Date().toISOString(),
      }),
    );
    // Constraint: Stripe keeps live billing objects, so "missing" under a live key means a wrong account's key.
    return new Response(null, { status: isBillingLive(process.env) ? 503 : 200 });
  }
}
