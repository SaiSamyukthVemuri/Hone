export const STUCK_PENDING_THRESHOLD_MINUTES = 60;

export const MANUAL_REVIEW_NEXT_STEP =
  "Review this PaymentIntent in the Stripe dashboard and compare it with the Hone attempt. Do NOT retry the charge or issue a refund blindly. Follow the live-payment readiness runbook (docs/16 §17) before any action. Resolve the related alert on the Ops alerts page once reconciled.";

export const PAYMENT_MANUAL_REVIEW_EVENT_PREFIXES = [
  "session_payment_",
  "payment_intent_",
  "payment_refund_",
  "payment_charge_",
  "charge_refunded_",
  "stripe_webhook_",
] as const;

export function isPaymentManualReviewEvent(
  event: string | null | undefined,
): boolean {
  if (!event) return false;
  return PAYMENT_MANUAL_REVIEW_EVENT_PREFIXES.some((p) => event.startsWith(p));
}

export function formatAmountLabel(
  amountCents: number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (amountCents == null || !Number.isFinite(amountCents)) return null;
  const code = (currency ?? "").trim().toUpperCase() || "(currency unknown)";
  return `$${(amountCents / 100).toFixed(2)} ${code}`;
}

function embedName(
  embed: { name: string | null } | { name: string | null }[] | null | undefined,
): string | null {
  const row = Array.isArray(embed) ? (embed[0] ?? null) : (embed ?? null);
  return row?.name ?? null;
}

export type StuckAttemptRow = {
  id: string;
  studio_id: string | null;
  studio?: { name: string | null } | { name: string | null }[] | null;
  client_id: string | null;
  session_id: string | null;
  appointment_id: string | null;
  charge_reason: string | null;
  amount_cents: number | null;
  currency: string | null;
  status: string | null;
  stripe_payment_intent_id: string | null;
  stripe_livemode: boolean | null;
  failure_code: string | null;
  created_at: string;
  updated_at: string;
  [extra: string]: unknown;
};

export type StuckAttemptView = {
  attemptId: string;
  studioId: string | null;
  studioName: string | null;
  clientId: string | null;
  sessionId: string | null;
  appointmentId: string | null;
  chargeReason: string | null;
  amountLabel: string | null;
  status: string | null;
  stripePaymentIntentId: string | null;
  livemode: boolean;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export function toStuckAttemptView(row: StuckAttemptRow): StuckAttemptView {
  return {
    attemptId: row.id,
    studioId: row.studio_id ?? null,
    studioName: embedName(row.studio),
    clientId: row.client_id ?? null,
    sessionId: row.session_id ?? null,
    appointmentId: row.appointment_id ?? null,
    chargeReason: row.charge_reason ?? null,
    amountLabel: formatAmountLabel(row.amount_cents, row.currency),
    status: row.status ?? null,
    stripePaymentIntentId: row.stripe_payment_intent_id ?? null,
    livemode: row.stripe_livemode === true,
    failureCode: row.failure_code ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type ReviewAlertRow = {
  id: string;
  created_at: string;
  severity: string;
  event: string;
  message: string;
  studio_id: string | null;
  client_id: string | null;
  appointment_id: string | null;
  stripe_payment_intent_id: string | null;
  route: string | null;
  safe_details?: Record<string, unknown> | null;
  resolved_at?: string | null;
  [extra: string]: unknown;
};

export type ReviewAlertView = {
  alertId: string;
  createdAt: string;
  severity: string;
  event: string;
  message: string;
  studioId: string | null;
  clientId: string | null;
  appointmentId: string | null;
  stripePaymentIntentId: string | null;
  route: string | null;
  repairableAttemptId: string | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Constraint: only a FAILED row may be recorded as paid; cancelled or blocked means refund (HON-196).
function repairableAttemptId(row: ReviewAlertRow): string | null {
  if (row.event !== "payment_intent_succeeded_local_terminal_mismatch") return null;
  const d = row.safe_details ?? {};
  const id = d.attempt_id;
  return d.local_status === "failed" && typeof id === "string" && UUID_RE.test(id) ? id : null;
}

export type ChargeRepairNotice = { code: string; text: string; ok: boolean };

const CHARGE_REPAIR_NOTICES: Record<string, ChargeRepairNotice> = Object.fromEntries(
  (
    [
      ["repaired", true, "Recorded as paid. The client was sent the normal receipt and the alert is resolved."],
      ["repaired_no_receipt", true, "Recorded as paid and the alert is resolved, but no receipt was sent. Send the client a receipt by hand."],
      ["repaired_alert_open", true, "Recorded as paid and the client was sent the normal receipt, but the alert is still open. Close it by hand."],
      ["repaired_no_receipt_alert_open", true, "Recorded as paid, but no receipt was sent and the alert is still open. Send the client a receipt and close the alert by hand."],
      ["repaired_receipt_uncertain", true, "Recorded as paid and the alert is resolved, but it is not known whether the receipt reached the client. Do not send another until you have confirmed it did not arrive."],
      ["repaired_receipt_uncertain_alert_open", true, "Recorded as paid, but it is not known whether the receipt reached the client and the alert is still open. Do not send another until you have confirmed it did not arrive, and close the alert by hand."],
      ["already_repaired", true, "This charge was already recorded as paid. Nothing changed."],
      ["collected_elsewhere", false, "Not recorded: this visit was collected another way. Refund the Stripe charge instead."],
      ["billed_after_failure", false, "Not recorded: the visit was billed after this charge failed, so the bill would not count it. Refund the Stripe charge instead."],
      ["exceeds_balance", false, "Not recorded: the charge is more than the visit's balance. Refund the Stripe charge instead."],
      ["stripe_not_paid", false, "Not recorded: Stripe does not show this charge as succeeded."],
      ["stripe_refunded", false, "Not recorded: the Stripe charge was refunded in part or in full. Handle it by hand."],
      ["stripe_disputed", false, "Not recorded: the Stripe charge is disputed. Handle it by hand."],
      ["identity_mismatch", false, "Not recorded: what Stripe shows does not match this charge (amount, currency, customer, account or mode)."],
      ["not_failed", false, "Not recorded: this charge is no longer failed."],
      ["stripe_unreadable", false, "Not recorded: Stripe could not be read. Try again later."],
      ["not_found", false, "Not recorded: the charge was not found."],
      ["invalid_input", false, "Not recorded: give a reason for the repair."],
      ["refused", false, "Not recorded: the database refused the repair."],
    ] as const
  ).map(([code, ok, text]) => [code, { code, ok, text }]),
);

export function chargeRepairNoticeFrom(raw: string | string[] | undefined): ChargeRepairNotice | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value !== undefined && Object.hasOwn(CHARGE_REPAIR_NOTICES, value) ? CHARGE_REPAIR_NOTICES[value] : null;
}

export function toReviewAlertView(row: ReviewAlertRow): ReviewAlertView {
  return {
    alertId: row.id,
    createdAt: row.created_at,
    severity: row.severity,
    event: row.event,
    message: row.message,
    studioId: row.studio_id ?? detailId(row, "studio_id"),
    clientId: row.client_id ?? detailId(row, "client_id"),
    appointmentId: row.appointment_id ?? null,
    stripePaymentIntentId: row.stripe_payment_intent_id ?? null,
    route: row.route ?? null,
    repairableAttemptId: repairableAttemptId(row),
  };
}

function detailId(row: ReviewAlertRow, key: "studio_id" | "client_id"): string | null {
  const v = row.safe_details?.[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function selectPaymentReviewAlerts(
  rows: ReadonlyArray<ReviewAlertRow>,
): ReviewAlertView[] {
  return rows
    .filter(
      (r) =>
        r.severity === "critical" &&
        r.resolved_at == null &&
        isPaymentManualReviewEvent(r.event),
    )
    .map(toReviewAlertView);
}
