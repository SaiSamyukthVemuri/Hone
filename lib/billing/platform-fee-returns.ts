
// Constraint: a lost dispute is money given back like a refund, and enters this plan as one.
export type RefundOnPayment = {
  id: string;
  amountCents: number;
  created: number;
  status: string | null;
  // Constraint: Hone refunds with refund_application_fee, so Stripe returns that part itself.
  byHone: boolean;
};
export type FeeReturnOnPayment = {
  id: string;
  amountCents: number;
  created: number;
  forRefundId: string | null;
};
export type FeeReturnPlan =
  // Constraint: while the fee part of a Hone refund is not visible at Stripe, nothing is sent.
  | { kind: "wait" }
  | { kind: "ready"; send: Array<{ refundId: string; amountCents: number }>; targetCents: number; complete: boolean };
// Constraint: Stripe takes this back when a refund by Hone fails later; the fee refund stays listed.
export type FeeTakenBack = { id: string; refundId: string; amountCents: number; created: number };
// Constraint: returned by a person at Stripe on the fee taken again; it is not a refund of the first fee.
export type FeeReturnedByHand = FeeTakenBack;

// Constraint: in both sandboxes Stripe makes a refund and its fee part in the same second.
const SAME_MOMENT_SECONDS = 2;

// Constraint: half up on the running total; a complete refund is always the whole fee.
export function feeShareOfRefunds(feeCents: number, paidCents: number, refundedCents: number): number {
  if (refundedCents <= 0 || paidCents <= 0) return 0;
  if (refundedCents >= paidCents) return feeCents;
  return Math.floor((2 * feeCents * refundedCents + paidCents) / (2 * paidCents));
}

export function planFeeReturns(input: { feeCents: number; paidCents: number; refunds: RefundOnPayment[]; returns: FeeReturnOnPayment[]; takenBack?: FeeTakenBack[]; byHand?: FeeReturnedByHand[] }): FeeReturnPlan {
  const { feeCents, paidCents, takenBack = [], byHand = [] } = input;
  const refunds = input.refunds
    .filter((r) => r.status !== "failed" && r.status !== "canceled")
    .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));

  // Constraint: a refund whose fee part is under one cent may return nothing, so it is not waited for.
  const withPart = refunds.filter((r) => r.byHone && Math.floor((feeCents * r.amountCents) / paidCents) >= 1);
  const expectedFromStripe = withPart.length + takenBack.filter((t) => t.amountCents > 0).length;
  const returnedCents = input.returns.reduce((n, f) => n + f.amountCents, 0);
  // Constraint: once the whole fee is back, Stripe returns nothing for a later refund, so none is waited for.
  const fromStripe = input.returns.filter((f) => f.forRefundId === null);
  // Constraint: a failed refund noted with 0 may have kept its part, which must not stand for a newer one.
  const newest = takenBack.some((t) => t.amountCents === 0) ? withPart.at(-1) : undefined;
  const newestMissing = !!newest && !fromStripe.some((f) => f.created >= newest.created - SAME_MOMENT_SECONDS);
  if (returnedCents < feeCents && (fromStripe.length < expectedFromStripe || newestMissing)) return { kind: "wait" };

  let refunded = 0;
  const shares = refunds.map((r) => {
    const before = feeShareOfRefunds(feeCents, paidCents, refunded);
    refunded += r.amountCents;
    return { refund: r, cents: feeShareOfRefunds(feeCents, paidCents, refunded) - before };
  });
  const targetCents = feeShareOfRefunds(feeCents, paidCents, refunded);

  const done = new Set(input.returns.map((f) => f.forRefundId));
  const open = shares.filter((s) => !s.refund.byHone && !done.has(s.refund.id));
  const keptCents = returnedCents - takenBack.reduce((n, t) => n + t.amountCents, 0) + byHand.reduce((n, t) => n + t.amountCents, 0);
  // Constraint: Stripe returns no more of a fee than its fee refunds left, taken back or not.
  let available = Math.min(targetCents - keptCents, feeCents - returnedCents);
  const send: Array<{ refundId: string; amountCents: number }> = [];
  open.forEach((s, i) => {
    if (s.refund.status !== "succeeded") return;
    const keptForOthers = open.reduce((n, o, j) => (j > i || (j < i && o.refund.status !== "succeeded") ? n + o.cents : n), 0);
    // Constraint: the last part of a complete refund also takes the cents Stripe rounded away before.
    const last = refunded >= paidCents && i === open.length - 1;
    const amountCents = Math.min(last ? s.cents + refunds.length : s.cents, available - keptForOthers);
    if (amountCents <= 0) return;
    available -= amountCents;
    send.push({ refundId: s.refund.id, amountCents });
  });
  return { kind: "ready", send, targetCents, complete: refunded >= paidCents };
}

// Constraint: Stripe rounds each refund by itself: a cent per refund is fine, none once all is refunded.
export function feeReturnsAgree(input: { feeCents: number; targetCents: number; returnedCents: number; refundCount: number; complete: boolean }): boolean {
  if (input.complete) return input.returnedCents === input.feeCents;
  return Math.abs(input.targetCents - input.returnedCents) <= input.refundCount;
}
