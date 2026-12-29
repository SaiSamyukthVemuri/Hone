import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";

export const STUCK_FEE_AFTER_MINUTES = 30;
export const STUCK_FEE_EVENT = "session_payment_needs_manual_review";
export const STUCK_FEE_SWEEP_READ_FAILED_EVENT = "stuck_fee_sweep_read_failed";
export const STUCK_FEE_REASON_NO_PI = "fee_stuck_no_pi";
export const STUCK_FEE_REASON_PI_UNRECONCILED = "fee_stuck_pi_unreconciled";
export const STUCK_FEE_BATCH_LIMIT = 200;
export const STUCK_FEE_MAX_PAGES = 10;
const ALERT_BATCH_SIZE = 80;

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

async function existingFeeAlerts(args: { admin: Admin }, ids: string[]): Promise<Set<string> | null> {
  const requested = new Set(ids);
  const keys = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    let query = args.admin
      .from("ops_alerts")
      .select("id, attempt_id:safe_details->>attempt_id, reason:safe_details->>reason", { count: "exact" })
      .eq("event", STUCK_FEE_EVENT)
      .in("safe_details->>attempt_id", ids)
      .in("safe_details->>reason", [STUCK_FEE_REASON_NO_PI, STUCK_FEE_REASON_PI_UNRECONCILED]);
    if (cursor) query = query.gt("id", cursor);
    const { data, error, count } = await query.order("id").limit(STUCK_FEE_BATCH_LIMIT);
    if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < data.length) return null;
    for (const alert of data) {
      if (!requested.has(alert?.attempt_id)) return null;
      if (alert.reason !== STUCK_FEE_REASON_NO_PI && alert.reason !== STUCK_FEE_REASON_PI_UNRECONCILED) return null;
      keys.add(`${alert.attempt_id}:${alert.reason}`);
    }
    if (data.length === count) return keys;
    const last = data.at(-1)?.id;
    if (typeof last !== "string" || !last || (cursor && last <= cursor)) return null;
    cursor = last;
  }
}

function pendingAfter(eligible: string, last: AttemptRow | undefined): string | null {
  if (!last) return null;
  const { updated_at: timestamp, id } = last;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) return null;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  return `and(or(${eligible}),or(updated_at.gt.${timestamp},and(updated_at.eq.${timestamp},id.gt.${id})))`;
}

export async function sweepStuckFeeAttempts(args: { admin: Admin; now?: Date }): Promise<StuckFeeSweepSummary> {
  const now = args.now ?? new Date();
  const cutoff = new Date(now.getTime() - STUCK_FEE_AFTER_MINUTES * 60_000).toISOString();
  const summary: StuckFeeSweepSummary = { scanned: 0, stuck: 0, alerted: 0, already_alerted: 0, alert_failed: 0, read_failed: false, truncated: false };

  const rows: AttemptRow[] = [];
  const eligible = `claimed_at.lt.${cutoff},and(claimed_at.is.null,updated_at.lt.${cutoff})`;
  let filter = eligible;
  let data: unknown = null;
  let error: unknown = null;
  for (let page = 0; page < STUCK_FEE_MAX_PAGES; page++) {
    const lastPage = page === STUCK_FEE_MAX_PAGES - 1;
    const res = await args.admin
      .from("payment_charge_attempts")
      .select(
        "id, studio_id, client_id, appointment_id, charge_reason, stripe_payment_intent_id, updated_at, claimed_at",
        lastPage ? { count: "exact" } : undefined,
      )
      .in("charge_reason", ["no_show_fee", "late_cancellation_fee"])
      .eq("status", "pending_stripe")
      .or(filter)
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true })
      .range(0, STUCK_FEE_BATCH_LIMIT - 1);
    data = res.data;
    error = res.error;
    if (error || !Array.isArray(data)) break;
    rows.push(...(data as AttemptRow[]));
    if (data.length === 0) break;
    if (lastPage) {
      summary.truncated = data.length >= STUCK_FEE_BATCH_LIMIT || res.count !== data.length;
      break;
    }
    const next = pendingAfter(eligible, rows.at(-1));
    if (!next || filter === next) {
      error = true;
      break;
    }
    filter = next;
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
  summary.stuck = rows.length;
  for (let start = 0; start < rows.length; start += ALERT_BATCH_SIZE) {
    const batch = rows.slice(start, start + ALERT_BATCH_SIZE);
    const existing = await existingFeeAlerts(args, batch.map((row) => row.id));
    if (!existing) {
      summary.alert_failed += batch.length;
      continue;
    }
    for (const row of batch) {
      const reason = row.stripe_payment_intent_id ? STUCK_FEE_REASON_PI_UNRECONCILED : STUCK_FEE_REASON_NO_PI;
      const key = `${row.id}:${reason}`;
      const result = existing.has(key) ? "duplicate" : await recordFeeAlert(row, reason, key);
      if (!result) {
        summary.alert_failed++;
        continue;
      }
      existing.add(key);
      if (result === "duplicate") summary.already_alerted++;
      else summary.alerted++;
    }
  }
  return summary;
}

function recordFeeAlert(row: AttemptRow, reason: typeof STUCK_FEE_REASON_NO_PI | typeof STUCK_FEE_REASON_PI_UNRECONCILED, dedupeKey: string) {
  return recordOpsAlertDurably({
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
  }, { dedupeKey });
}
