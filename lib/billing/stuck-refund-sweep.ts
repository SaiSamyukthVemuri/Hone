import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";

export const STUCK_REFUND_AFTER_MINUTES = 30;
export const STUCK_REFUND_EVENT = "payment_refund_needs_manual_review";
export const STUCK_REFUND_READ_FAILED_EVENT = "stuck_refund_sweep_read_failed";
export const STUCK_REFUND_REASON_NOT_SENT = "refund_stuck_not_sent";
export const STUCK_REFUND_REASON_UNSETTLED = "refund_stuck_unsettled";
export const STUCK_REFUND_READ_LIMIT = 500;

const ROUTE = "lib/billing/stuck-refund-sweep:sweepStuckPaymentRefunds";

type StuckRefundRow = {
  id: string;
  studio_id: string;
  appointment_id: string | null;
  attempt_id: string;
  amount_cents: number;
  currency: string;
  stripe_refund_id: string | null;
  legacy: boolean;
  requested_at: string;
};

type Admin = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type StuckRefundSweepSummary = {
  scanned: number;
  stuck: number;
  alerted: number;
  already_alerted: number;
  alert_failed: number;
  read_failed: boolean;
  truncated: boolean;
};

function stuckMessage(stuckReason: string, legacy: boolean): string {
  const what = legacy ? "A whole-payment card refund" : "A partial card refund";
  const state = stuckReason === STUCK_REFUND_REASON_NOT_SENT
    ? "and Hone holds no Stripe refund for it; the request may have stopped before or during the Stripe call"
    : "after Stripe accepted it, and no final state was recorded";
  const next = legacy
    ? "Check Stripe for this payment's refunds before anyone retries."
    : "Search Stripe for a refund whose metadata names this payment refund id, then have the owner use Check refund status on the visit, which reuses the same idempotency key.";
  return `${what} has been pending for more than ${STUCK_REFUND_AFTER_MINUTES} minutes ${state}. Nothing was changed. ${next}`;
}

// Constraint: alert only, never Stripe; Check refund status re-drives with the same idempotency key.
export async function sweepStuckPaymentRefunds(args: { admin: Admin; now?: Date }): Promise<StuckRefundSweepSummary> {
  const now = args.now ?? new Date();
  const cutoff = new Date(now.getTime() - STUCK_REFUND_AFTER_MINUTES * 60_000).toISOString();
  const summary: StuckRefundSweepSummary = { scanned: 0, stuck: 0, alerted: 0, already_alerted: 0, alert_failed: 0, read_failed: false, truncated: false };

  const { data, error } = await args.admin.rpc("list_stuck_payment_refunds", { p_requested_before: cutoff, p_limit: STUCK_REFUND_READ_LIMIT + 1 });
  if (error || !Array.isArray(data)) {
    summary.read_failed = true;
    await recordOpsAlertDurably({
      severity: "critical",
      event: STUCK_REFUND_READ_FAILED_EVENT,
      message: "The stuck partial refund sweep could not read pending refunds, so no stuck refund can be detected right now. Nothing was changed.",
      route: ROUTE,
      safeDetails: { stuck_reason: "sweep_read_failed" },
    });
    return summary;
  }
  const rows = (data as StuckRefundRow[]).slice(0, STUCK_REFUND_READ_LIMIT);
  summary.truncated = data.length > STUCK_REFUND_READ_LIMIT;
  summary.scanned = rows.length;

  for (const row of rows) {
    const stuckReason = row.stripe_refund_id ? STUCK_REFUND_REASON_UNSETTLED : STUCK_REFUND_REASON_NOT_SENT;
    summary.stuck++;

    const { data: existing, error: existingErr } = await args.admin
      .from("ops_alerts")
      .select("id")
      .eq("event", STUCK_REFUND_EVENT)
      .eq("safe_details->>payment_refund_id", row.id)
      .eq("safe_details->>stuck_reason", stuckReason)
      .limit(1);
    if (existingErr || !Array.isArray(existing)) {
      summary.alert_failed++;
      continue;
    }
    if (existing.length > 0) {
      summary.already_alerted++;
      continue;
    }

    const persisted = await recordOpsAlertDurably({
      severity: "critical",
      event: STUCK_REFUND_EVENT,
      message: stuckMessage(stuckReason, row.legacy),
      studioId: row.studio_id,
      appointmentId: row.appointment_id,
      route: ROUTE,
      safeDetails: {
        payment_refund_id: row.id,
        attempt_id: row.attempt_id,
        stripe_refund_id: row.stripe_refund_id,
        amount_cents: row.amount_cents,
        currency: row.currency,
        legacy: row.legacy,
        stuck_reason: stuckReason,
        pending_since: row.requested_at,
        threshold_minutes: STUCK_REFUND_AFTER_MINUTES,
      },
    });
    if (persisted) summary.alerted++;
    else summary.alert_failed++;
  }
  return summary;
}
