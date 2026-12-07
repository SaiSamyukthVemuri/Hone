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
};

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
