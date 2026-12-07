export type RefundDisplayInput = {
  chargeStatus: string | null;
  amountCents: number | null;
  refundStatus: string | null;
  refundAmountCents: number | null;
  providerRefundStatus: string | null;
  stripeRefundId: string | null;
  cumulativeFullRefundVerified: boolean;
};

export type RefundDisplayKind =
  | "not_refunded"
  | "refunded"
  | "pending"
  | "needs_action"
  | "failed"
  | "needs_review"
  | "unclear";

export type RefundDisplay = {
  kind: RefundDisplayKind;
  remainingRefundableCents: number | null;
  mayStartRefund: boolean;
};

const KNOWN_OURS = [null, "pending_stripe", "succeeded", "failed"];
const KNOWN_PROVIDER = [null, "pending", "requires_action", "succeeded", "failed", "canceled"];

function remaining(i: RefundDisplayInput, refunded: number): number | null {
  if (typeof i.amountCents !== "number" || i.amountCents < 0) return null;
  if (!Number.isInteger(refunded) || refunded < 0 || refunded > i.amountCents) return null;
  return i.amountCents - refunded;
}

export function refundDisplayState(i: RefundDisplayInput): RefundDisplay {
  const unclear: RefundDisplay = { kind: "unclear", remainingRefundableCents: null, mayStartRefund: false };
  if (i.chargeStatus !== "succeeded") {
    return { kind: "not_refunded", remainingRefundableCents: 0, mayStartRefund: false };
  }
  const ours = i.refundStatus ?? null;
  const provider = i.providerRefundStatus ?? null;
  if (!KNOWN_OURS.includes(ours) || !KNOWN_PROVIDER.includes(provider)) return unclear;

  if (ours === "pending_stripe") {
    if (provider === null || provider === "pending") {
      return { kind: "pending", remainingRefundableCents: null, mayStartRefund: false };
    }
    if (provider === "requires_action") {
      return { kind: "needs_action", remainingRefundableCents: null, mayStartRefund: false };
    }
    return unclear;
  }

  if (ours === "succeeded") {
    if (
      i.cumulativeFullRefundVerified === true &&
      typeof i.amountCents === "number" &&
      typeof i.refundAmountCents === "number" &&
      remaining(i, i.refundAmountCents) === 0
    ) {
      return { kind: "refunded", remainingRefundableCents: 0, mayStartRefund: false };
    }
    if (provider !== null && provider !== "succeeded") {
      if (provider === "pending") return { kind: "pending", remainingRefundableCents: null, mayStartRefund: false };
      if (provider === "requires_action") {
        return { kind: "needs_action", remainingRefundableCents: null, mayStartRefund: false };
      }
      return unclear;
    }
    if (typeof i.refundAmountCents !== "number") return unclear;
    const rem = remaining(i, i.refundAmountCents);
    if (rem === null) return unclear;
    return { kind: "refunded", remainingRefundableCents: rem, mayStartRefund: false };
  }

  const hasProviderTrace = provider !== null || i.stripeRefundId !== null;
  if (provider === null || provider === "failed" || provider === "canceled") {
    const rem = remaining(i, 0);
    if (hasProviderTrace) {
      return { kind: "needs_review", remainingRefundableCents: rem, mayStartRefund: false };
    }
    if (ours === "failed") {
      return { kind: "failed", remainingRefundableCents: rem, mayStartRefund: rem !== null && rem > 0 };
    }
    return { kind: "not_refunded", remainingRefundableCents: rem, mayStartRefund: rem !== null && rem > 0 };
  }
  return unclear;
}
