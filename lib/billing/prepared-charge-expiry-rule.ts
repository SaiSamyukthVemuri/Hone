export const PREPARED_CHARGE_TTL_MS = 24 * 60 * 60 * 1000;
export const PREPARED_CHARGE_EXPIRED_REASON = "Expired: prepared 24 hours ago and never sent for payment.";

export function preparedChargeCutoff(now: number = Date.now()): string {
  return new Date(now - PREPARED_CHARGE_TTL_MS).toISOString();
}

// Constraint: only a ready charge, never sent to Stripe, expires (Sam, #2301).
export function isPreparedChargeExpired(row: { status: string | null | undefined; created_at: string | null | undefined }, now: number = Date.now()): boolean {
  if (row.status !== "ready" || !row.created_at) return false;
  const preparedAt = Date.parse(row.created_at);
  return Number.isFinite(preparedAt) && now - preparedAt >= PREPARED_CHARGE_TTL_MS;
}

export function isRecordedExpiry(row: { status: string | null | undefined; cancelled_reason?: string | null }): boolean {
  return row.status === "cancelled" && row.cancelled_reason === PREPARED_CHARGE_EXPIRED_REASON;
}

export function sessionAttemptDisplayStatus(
  row: { status: string; created_at: string | null; cancelled_reason?: string | null },
  now: number = Date.now(),
): string {
  return isPreparedChargeExpired(row, now) || isRecordedExpiry(row) ? "expired" : row.status;
}
