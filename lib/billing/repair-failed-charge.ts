import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { sendPaymentChargeReceipt } from "@/lib/billing/payment-receipt";
import { dbErrorCode } from "@/lib/logging/error-class";

// Constraint: Stripe is read, never written; the 0459 command refuses a double collection (HON-196).

const COMMAND_RESULTS = [
  "repaired",
  "already_repaired",
  "not_failed",
  "not_found",
  "invalid_input",
  "identity_mismatch",
  "collected_elsewhere",
  "billed_after_failure",
  "exceeds_balance",
] as const;

export type RepairFailedChargeOutcome =
  | (typeof COMMAND_RESULTS)[number]
  | "stripe_not_paid"
  | "stripe_refunded"
  | "stripe_disputed"
  | "stripe_unreadable"
  | "refused";

export type RepairReceipt = "sent" | "not_sent" | "uncertain";

export type RepairFailedChargeResult = { outcome: RepairFailedChargeOutcome; receipt?: RepairReceipt };

// Constraint: these hold the receipt claim because the email may have gone; never invite a resend (duplicate receipt).
const UNCERTAIN_RECEIPT_REASONS: ReadonlySet<string> = new Set(["send_ambiguous_state_not_recorded", "sent_but_record_update_failed", "in_flight"]);

type AttemptRow = {
  id: string;
  studio_id: string;
  status: string;
  amount_cents: number;
  currency: string;
  stripe_livemode: boolean;
  stripe_account_id: string | null;
  stripe_customer_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  created_by_practitioner_id: string | null;
};

const idOf = (v: unknown): string | null =>
  typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null;

export async function repairFailedCharge(args: {
  attemptId: string;
  operatorId: string;
  reason: string;
}): Promise<RepairFailedChargeResult> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, studio_id, status, amount_cents, currency, stripe_livemode, stripe_account_id, stripe_customer_id, stripe_payment_intent_id, stripe_charge_id, created_by_practitioner_id",
    )
    .eq("id", args.attemptId)
    .maybeSingle();
  if (error) throw new Error(`repair_failed_charge_read_failed:${dbErrorCode(error)}`);
  if (!data) return { outcome: "not_found" };
  const row = data as AttemptRow;

  const command = async (evidence: Record<string, unknown>): Promise<RepairFailedChargeOutcome> => {
    const { data: rows, error: rpcError } = await admin.rpc("repair_failed_charge_as_paid", {
      p_attempt_id: row.id,
      p_operator_id: args.operatorId,
      p_reason: args.reason,
      p_evidence: evidence,
    });
    if (rpcError) throw new Error(`repair_failed_charge_command_failed:${dbErrorCode(rpcError)}`);
    const result = (Array.isArray(rows) ? rows[0] : rows)?.result;
    return (COMMAND_RESULTS as readonly string[]).includes(result) ? (result as RepairFailedChargeOutcome) : "refused";
  };

  if (row.status !== "failed") return { outcome: await command({}) };

  const piId = row.stripe_payment_intent_id;
  const account = row.stripe_account_id;
  if (!piId || !account || row.stripe_livemode !== inferStripeLivemode()) return { outcome: "identity_mismatch" };

  let pi: Stripe.PaymentIntent;
  let charge: Stripe.Charge;
  try {
    const stripe = await getSessionPaymentStripe(row.studio_id, "existing_account", { accountId: account, livemode: row.stripe_livemode });
    pi = await stripe.paymentIntents.retrieve(piId, undefined, { stripeAccount: account });
    if (pi.status !== "succeeded") return { outcome: "stripe_not_paid" };
    const chargeId = idOf(pi.latest_charge);
    if (
      pi.id !== piId ||
      !chargeId ||
      pi.amount_received !== row.amount_cents ||
      String(pi.currency ?? "").toLowerCase() !== row.currency ||
      idOf(pi.customer) !== row.stripe_customer_id ||
      pi.livemode !== row.stripe_livemode
    ) {
      return { outcome: "identity_mismatch" };
    }
    charge = await stripe.charges.retrieve(chargeId, undefined, { stripeAccount: account });
  } catch {
    return { outcome: "stripe_unreadable" };
  }
  if (!charge || charge.id !== idOf(pi.latest_charge) || idOf(charge.payment_intent) !== piId || typeof charge.created !== "number") {
    return { outcome: "identity_mismatch" };
  }
  if (charge.refunded || charge.amount_refunded !== 0) return { outcome: "stripe_refunded" };
  if (charge.disputed) return { outcome: "stripe_disputed" };

  const outcome = await command({
    studio_id: row.studio_id,
    stripe_account_id: account,
    livemode: row.stripe_livemode,
    customer_id: row.stripe_customer_id,
    payment_intent_id: piId,
    payment_intent_status: pi.status,
    charge_id: charge.id,
    amount_received_cents: pi.amount_received,
    amount_refunded_cents: charge.amount_refunded,
    currency: row.currency,
    charged_at: new Date(charge.created * 1000).toISOString(),
  });
  if (outcome !== "repaired") return { outcome };

  let receipt: RepairReceipt = "not_sent";
  if (row.created_by_practitioner_id) {
    try {
      const sent = await sendPaymentChargeReceipt({ attemptId: row.id, studioId: row.studio_id, practitionerId: row.created_by_practitioner_id });
      receipt = sent.ok ? "sent" : UNCERTAIN_RECEIPT_REASONS.has(sent.reason) ? "uncertain" : "not_sent";
    } catch {
      receipt = "uncertain";
    }
  }
  return { outcome, receipt };
}
