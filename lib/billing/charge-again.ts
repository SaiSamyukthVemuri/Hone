import { refundDisplayState } from "@/lib/billing/refund-display-state";
import type { SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";

type AttemptFacts = Pick<
  SessionPaymentExistingAttemptSummary,
  "status" | "amountCents" | "refundStatus" | "refundAmountCents" | "stripeRefundStatus" | "stripeRefundId" | "cumulativeFullRefundVerified"
>;

function refundedInFullAtStripe(a: AttemptFacts): boolean {
  const r = refundDisplayState({
    chargeStatus: a.status,
    amountCents: a.amountCents,
    refundStatus: a.refundStatus,
    refundAmountCents: a.refundAmountCents,
    providerRefundStatus: a.stripeRefundStatus,
    stripeRefundId: a.stripeRefundId,
    cumulativeFullRefundVerified: a.cumulativeFullRefundVerified,
  });
  return r.kind === "refunded" && r.remainingRefundableCents === 0
    && (a.cumulativeFullRefundVerified === true || a.stripeRefundStatus === "succeeded");
}

// Constraint: charge again only after a Stripe-confirmed full refund, with nothing in flight (#2124).
export function mayChargeAgainAfterFullRefund(attempts: readonly AttemptFacts[]): boolean {
  let refunded = false;
  for (const a of attempts) {
    if (a.status === "ready" || a.status === "pending_stripe") return false;
    if (a.status !== "succeeded") continue;
    if (!refundedInFullAtStripe(a)) return false;
    refunded = true;
  }
  return refunded;
}

export type SplitOffer = "split" | "charge_again" | null;

export function splitOfferFor(args: {
  splitEnabled: boolean;
  billed: boolean;
  canRecord: boolean;
  settled: boolean;
  quotedAmountCents: number | null;
  attempts: readonly AttemptFacts[] | null;
}): SplitOffer {
  if (!args.splitEnabled || args.billed || !args.canRecord || args.settled || (args.quotedAmountCents ?? 0) <= 0) return null;
  const attempts = args.attempts ?? [];
  if (!attempts.some((a) => ["ready", "pending_stripe", "succeeded"].includes(a.status))) return "split";
  return mayChargeAgainAfterFullRefund(attempts) ? "charge_again" : null;
}
