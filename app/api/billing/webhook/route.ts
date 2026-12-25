import { randomUUID } from "node:crypto";
import { after } from "next/server";
import Stripe from "stripe";
import { ownBillingEvent, recordBillingEvent } from "@/lib/admin/business/record";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { alertKeyRefusal } from "@/lib/subscriptions/key-refusal-alert";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import { alertAfterBillingApply, type BillingOperatorAlert, type HeldPurchase } from "@/lib/subscriptions/paid-studio-alert";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import { reconcileVoidedRenewals, type RenewalRow, type RenewalVoidScope } from "@/lib/subscriptions/renewal-voids";
import { sendPurchaseNotices } from "@/lib/subscriptions/send-notices";
import { deliverStudioWelcome, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { getRequiredAppOrigin } from "@/lib/app-origin";

export const dynamic = "force-dynamic";

const OPERATOR_ALERT_MESSAGES: Record<Exclude<BillingOperatorAlert["event"], "paid_signup_held_for_operator">, string> = {
  paid_invoice_refused_for_operator:
    "A paid Hone subscription invoice was refused. Look at the customer in Stripe first: if this invoice belongs to an ended subscription and a newer one is active, Stripe sent an old event again and nothing is wrong, so do not refund it. Otherwise review the subscription; cancel and refund it if it is not wanted.",
  paid_invoice_unrecognized_for_operator:
    "A paid Hone subscription invoice failed Hone's check and was not applied. If it is a first payment, the buyer has paid and has no studio. The reason in the details names the part that is wrong. If a setting in Hone is wrong, for example a plan's price id, correct it. Then open the invoice.paid event in Stripe within 15 days and press Resend: Hone checks the invoice again and opens the studio. A paid invoice cannot be changed, so if the invoice itself is wrong, cancel the subscription and refund the payment in Stripe.",
  paid_invoice_not_applied_for_operator:
    "A paid Hone subscription invoice was not applied. If it is the studio's first invoice and the studio is open, Stripe sent an old event again and nothing is wrong. Otherwise Hone may not have recorded it and the studio can be paused: review the invoice in Stripe. The reason is in the details.",
  failed_renewal_refused_for_operator:
    "A failed renewal of a Hone subscription was refused, so no unpaid warning or lock follows. If that invoice was paid since, or the subscription ended, nothing is wrong. Otherwise review the subscription in Stripe.",
  subscription_tax_off_for_operator:
    "A Hone subscription was paid while Stripe's automatic tax was off or not finished, so this payment may carry no tax. The payment was accepted and the studio is open. Hone turns automatic tax on again for the next payment; if the billing address gives no place, a second alert says so. Check with the accountant if tax is owed on this payment.",
  subscription_tax_not_collected_for_operator:
    "Hone subscriptions were paid with no tax in this place, because Stripe Tax has no registration there or gave no usable answer. Stripe's reason is in the details. Check with the accountant if Hone must register there.",
  subscription_tax_address_for_operator:
    "Stripe turned automatic tax off for a Hone subscription, because the billing address gives no place. This is not a failed payment and the studio stays open. The owner gets one email with a link to correct the address. Hone turns tax on again as soon as Stripe reports the new address. If the renewal date in the details comes first, that payment carries no tax.",
  subscription_invoice_unfinished_for_operator:
    "Stripe could not finish a Hone subscription invoice, so nobody was charged. This is not a failed payment and nothing is locked. The code in the details says why. Put that right in Stripe, then finalize the draft invoice there. If the billing address is the reason, the owner gets an email to correct it.",
  first_tax_without_email_for_operator:
    "A Hone subscription was charged a tax it did not have before, and the owner got no email about it. The details name the tax. The payment was accepted. Write to the owner. Then check in Stripe that the webhook sends invoice.upcoming, and look for a failed subscription email.",
};

function alertKey(alert: BillingOperatorAlert): string {
  if (alert.event === "paid_signup_held_for_operator") return alert.details.attempt_id;
  if (alert.event === "subscription_tax_not_collected_for_operator") return Object.values(alert.details).join(":");
  if (alert.event === "subscription_tax_address_for_operator") return `${alert.details.subscription_id}:${alert.details.renews_at}`;
  return "reason" in alert.details ? `${alert.details.invoice_id}:${alert.details.reason}` : alert.details.invoice_id;
}

function recordBillingOperatorAlert(alert: BillingOperatorAlert): Promise<boolean> {
  return recordOpsAlertDurably({
    severity: alert.event === "subscription_tax_not_collected_for_operator" ? "warning" : "critical",
    event: alert.event,
    message: alert.event === "paid_signup_held_for_operator" ? alert.message : OPERATOR_ALERT_MESSAGES[alert.event],
    stripeEventId: alert.stripeEventId,
    route: "/api/billing/webhook",
    safeDetails: alert.details,
    dedupeKey: alertKey(alert),
  });
}

// Constraint: runs after Stripe has its answer, so a payment never waits or fails for the Admin figures.
function keepMoneyRecord(raw: string, signature: string, billing: ReturnType<typeof createBillingStripeClient>): void {
  try {
    const event = ownBillingEvent(billing, raw, signature, process.env);
    if (event) after(() => recordBillingEvent(createAdminClient, billing, event));
  } catch {
    console.error(JSON.stringify({ event: "admin_money_record_not_planned", timestamp: new Date().toISOString() }));
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!billingRuntimeEnabled(process.env))
    return new Response(null, { status: 404 });
  if (!process.env.HONE_BILLING_WEBHOOK_SECRET)
    return new Response(null, { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response(null, { status: 400 });
  const purchases = new Set<string>();
  try {
    const billing = createBillingStripeClient(process.env);
    const invoiceKnown = async (attempt: string, invoice: string, failed: boolean) => {
      const { data, error } = await createAdminClient().rpc("hone_billing_invoice_known", { p_attempt: attempt, p_invoice: invoice, p_failed: failed });
      if (error) throw new Error("billing_store_unavailable");
      return data === true;
    };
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
    const raw = await request.text();
    const status = await acceptBillingInvoice(
      raw,
      signature,
      billing,
      process.env,
      async (command) => {
        purchases.add(command.p_attempt);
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
          () => apply({ ...command, p_event: `${command.p_event}:held-check:${randomUUID()}` }),
          async () => {
            const { data: held, error } = await admin.rpc("hone_held_purchase", { p_attempt: command.p_attempt });
            return error ? null : (held as HeldPurchase | null);
          },
          () => invoiceKnown(command.p_attempt, command.p_invoice, command.p_kind === "renewal_failed"));
        if (command.p_kind === "initial_paid" && !command.p_restart && data === "provisioned") {
          try {
            const { data: bought, error } = await admin.rpc("hone_studios_of_purchases", { p_attempts: [command.p_attempt] });
            const studio = !error && Array.isArray(bought) ? bought[0]?.studio_id : null;
            if (typeof studio === "string") await deliverStudioWelcome(studio, studioWelcomeDeps(admin, getRequiredAppOrigin()));
          } catch {
          }
        }
        return data;
      },
      {
        recordCancellation: async (command) => {
          purchases.add(command.p_attempt);
          const { data, error } = await createAdminClient().rpc("record_hone_subscription_ended", command);
          if (error) throw new Error("billing_store_unavailable");
          return data === true;
        },
        recordSchedule: async (command) => {
          purchases.add(command.p_attempt);
          const { data, error } = await createAdminClient().rpc("record_hone_cancel_schedule", command);
          if (error) throw new Error("billing_store_unavailable");
          return data === true;
        },
        reportUnrecognized: recordBillingOperatorAlert,
        invoiceKnown,
        reconcileVoids,
        tax: {
          client: billing,
          env: process.env,
          report: recordBillingOperatorAlert,
          oweStart: async (command) => {
            purchases.add(command.p_attempt);
            const { data, error } = await createAdminClient().rpc("owe_hone_tax_start", command);
            if (error) throw new Error("billing_store_unavailable");
            return data === true;
          },
          oweAddress: async (command) => {
            purchases.add(command.p_attempt);
            const { data, error } = await createAdminClient().rpc("owe_hone_tax_notice", command);
            if (error) throw new Error("billing_store_unavailable");
            return data === true;
          },
          oweRenewal: async (command) => {
            purchases.add(command.p_attempt);
            const { data, error } = await createAdminClient().rpc("owe_hone_renewal_notice", command);
            if (error) throw new Error("billing_store_unavailable");
            return data === true;
          },
          taxesAnnounced: async (attempt, renewsAt) => {
            const { data, error } = await createAdminClient().rpc("hone_taxes_announced", { p_attempt: attempt, p_renews_at: renewsAt });
            if (error || !Array.isArray(data)) throw new Error("billing_store_unavailable");
            return data;
          },
        },
      },
    );
    if (status === 200) await sendPurchaseNotices(purchases);
    if (status === 200) keepMoneyRecord(raw, signature, billing);
    return new Response(null, { status });
  } catch (error) {
    await alertKeyRefusal(error, "/api/billing/webhook");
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
