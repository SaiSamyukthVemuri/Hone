import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";

export const STUCK_FEE_AFTER_MINUTES = 30;
export const STUCK_FEE_EVENT = "session_payment_needs_manual_review";
export const STUCK_FEE_SWEEP_READ_FAILED_EVENT = "stuck_fee_sweep_read_failed";
export const STUCK_FEE_REASON_NO_PI = "fee_stuck_no_pi";
export const STUCK_FEE_REASON_PI_UNRECONCILED = "fee_stuck_pi_unreconciled";
export const STUCK_FEE_BATCH_LIMIT = 200;
export const STUCK_FEE_MAX_PAGES = 10;

type AttemptRow = {
  id: string;
  studio_id: string;
  client_id: string | null;
  appointment_id: string | null;
  charge_reason: string;
  stripe_payment_intent_id: string | null;
  updated_at: string;
  claimed_at: string | null;
};

type Admin = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export type StuckFeeSweepSummary = {
  scanned: number;
  stuck: number;
  alerted: number;
  already_alerted: number;
  alert_failed: number;
  read_failed: boolean;
  truncated: boolean;
};

export async function sweepStuckFeeAttempts(args: { admin: Admin; now?: Date }): Promise<StuckFeeSweepSummary> {
  const now = args.now ?? new Date();
  const cutoff = new Date(now.getTime() - STUCK_FEE_AFTER_MINUTES * 60_000).toISOString();
  const summary: StuckFeeSweepSummary = { scanned: 0, stuck: 0, alerted: 0, already_alerted: 0, alert_failed: 0, read_failed: false, truncated: false };

  const rows: AttemptRow[] = [];
  let data: unknown = null;
  let error: unknown = null;
  for (let page = 0; page < STUCK_FEE_MAX_PAGES; page++) {
    const from = page * STUCK_FEE_BATCH_LIMIT;
    const res = await args.admin
      .from("payment_charge_attempts")
      .select("id, studio_id, client_id, appointment_id, charge_reason, stripe_payment_intent_id, updated_at, claimed_at")
      .in("charge_reason", ["no_show_fee", "late_cancellation_fee"])
      .eq("status", "pending_stripe")
      .or(`claimed_at.lt.${cutoff},and(claimed_at.is.null,updated_at.lt.${cutoff})`)
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + STUCK_FEE_BATCH_LIMIT - 1);
    data = res.data;
    error = res.error;
    if (error || !Array.isArray(data)) break;
    rows.push(...(data as AttemptRow[]));
    if (data.length < STUCK_FEE_BATCH_LIMIT) break;
    if (page === STUCK_FEE_MAX_PAGES - 1) summary.truncated = true;
  }
  if (error || !Array.isArray(data)) {
    summary.read_failed = true;
    await recordOpsAlertDurably({
      severity: "critical",
      event: STUCK_FEE_SWEEP_READ_FAILED_EVENT,
      message: "The stuck manual fee sweep could not read fee attempts, so no stuck fee can be detected right now. Nothing was changed.",
      route: "lib/billing/stuck-fee-sweep:sweepStuckFeeAttempts",
      safeDetails: { reason: "sweep_read_failed" },
    });
    return summary;
  }

  summary.scanned = rows.length;
  for (const row of rows) {
    const reason = row.stripe_payment_intent_id ? STUCK_FEE_REASON_PI_UNRECONCILED : STUCK_FEE_REASON_NO_PI;
    summary.stuck++;

    const { data: existing, error: existingErr } = await args.admin
      .from("ops_alerts")
      .select("id")
      .eq("event", STUCK_FEE_EVENT)
      .eq("safe_details->>attempt_id", row.id)
      .eq("safe_details->>reason", reason)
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
      event: STUCK_FEE_EVENT,
      message:
        reason === STUCK_FEE_REASON_NO_PI
          ? `A manual fee has been pending for more than ${STUCK_FEE_AFTER_MINUTES} minutes with no PaymentIntent id. Nothing was changed. Check Stripe before anyone retries.`
          : `A manual fee has been pending for more than ${STUCK_FEE_AFTER_MINUTES} minutes with a PaymentIntent that never reached a final state. Nothing was changed. Check Stripe.`,
      studioId: row.studio_id,
      clientId: row.client_id,
      appointmentId: row.appointment_id,
      stripePaymentIntentId: row.stripe_payment_intent_id,
      route: "lib/billing/stuck-fee-sweep:sweepStuckFeeAttempts",
      safeDetails: {
        attempt_id: row.id,
        charge_reason: row.charge_reason,
        reason,
        pending_since: row.claimed_at ?? row.updated_at,
        pending_since_source: row.claimed_at ? "claimed_at" : "updated_at",
        threshold_minutes: STUCK_FEE_AFTER_MINUTES,
      },
    }, { dedupeKey: `${row.id}:${reason}` });
    if (persisted === "duplicate") summary.already_alerted++;
    else if (persisted) summary.alerted++;
    else summary.alert_failed++;
  }
  return summary;
}
