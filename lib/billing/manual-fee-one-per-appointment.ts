import { feeAttemptState, type FeeAttemptStateKind } from "@/lib/billing/manual-fee-attempt-state";
import type { ManualFeeChargeType } from "@/lib/billing/manual-fee-types";

export const ONE_FEE_PER_APPOINTMENT_MESSAGE =
  "Only one manual fee can be taken per appointment, and this appointment already has one that is charged or still open.";
export const SAME_TYPE_ACTIVE_MESSAGE = "An active fee charge attempt already exists for this appointment.";

export type OneFeeAttempt = {
  id: string;
  charge_type: ManualFeeChargeType;
  status: string | null | undefined;
  created_at: string;
  failure_code?: string | null;
  stripe_payment_intent_id?: string | null;
  stripe_charge_id?: string | null;
  stripe_status?: string | null;
  charged_at?: string | null;
  updated_at?: string | null;
  cancelled_reason?: string | null;
};

const FREES_THE_APPOINTMENT = new Set<FeeAttemptStateKind>(["failed", "cancelled", "needs_action", "expired"]);

export function attemptBlocksAnotherFee(a: OneFeeAttempt, now: Date): boolean {
  const s = feeAttemptState(
    {
      status: a.status,
      failure_code: a.failure_code ?? null,
      has_payment_intent: !!a.stripe_payment_intent_id,
      stripe_status: a.stripe_status ?? null,
      stripe_charge_id: a.stripe_charge_id ?? null,
      charged_at: a.charged_at ?? null,
      updated_at: a.updated_at ?? null,
      created_at: a.created_at,
      cancelled_reason: a.cancelled_reason ?? null,
    },
    now,
  );
  return !FREES_THE_APPOINTMENT.has(s.kind);
}

export function feePrepareBlock(
  attempts: readonly OneFeeAttempt[],
  chargeType: ManualFeeChargeType,
  now: Date,
): string | null {
  const blockers = attempts.filter((a) => attemptBlocksAnotherFee(a, now));
  if (blockers.length === 0) return null;
  return blockers.some((a) => a.charge_type === chargeType) ? SAME_TYPE_ACTIVE_MESSAGE : ONE_FEE_PER_APPOINTMENT_MESSAGE;
}

function earlier(a: { created_at: string; id: string }, b: { created_at: string; id: string }): boolean {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at;
  return a.id < b.id;
}

export function feeExecuteBlock(
  self: { id: string; created_at: string },
  others: readonly OneFeeAttempt[],
  now: Date,
): string | null {
  for (const o of others) {
    if (o.id === self.id) continue;
    if (!attemptBlocksAnotherFee(o, now)) continue;
    const isReady = o.status === "ready";
    if (!isReady) return ONE_FEE_PER_APPOINTMENT_MESSAGE;
    if (earlier(o, self)) return ONE_FEE_PER_APPOINTMENT_MESSAGE;
  }
  return null;
}
