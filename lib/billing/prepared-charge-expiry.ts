import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";

type Admin = ReturnType<typeof createAdminClient>;

export const PREPARED_CHARGE_TTL_MS = 24 * 60 * 60 * 1000;
export const PREPARED_CHARGE_EXPIRED_REASON = "Expired: prepared 24 hours ago and never sent for payment.";
export const PREPARED_CHARGE_EXPIRED_MESSAGE =
  "This prepared charge expired after 24 hours without being sent, so no charge was made. Prepare it again to collect the balance.";

export function preparedChargeCutoff(now: number = Date.now()): string {
  return new Date(now - PREPARED_CHARGE_TTL_MS).toISOString();
}

// Constraint: only a ready charge, never sent to Stripe, expires (Sam, #2301).
export function isPreparedChargeExpired(row: { status: string; created_at: string | null | undefined }, now: number = Date.now()): boolean {
  if (row.status !== "ready" || !row.created_at) return false;
  const preparedAt = Date.parse(row.created_at);
  return Number.isFinite(preparedAt) && now - preparedAt >= PREPARED_CHARGE_TTL_MS;
}

export type PreparedChargeScope =
  | { studioId: string; attemptId: string }
  | { studioId: string; sessionId: string }
  | { studioId: string; appointmentId: string; chargeReason: string };

export async function expireStalePreparedCharges(
  admin: Admin,
  scope: PreparedChargeScope,
  now: number = Date.now(),
): Promise<{ ok: true; expired: number } | { ok: false }> {
  let query = admin
    .from("payment_charge_attempts")
    .update({
      status: "cancelled",
      cancelled_at: new Date(now).toISOString(),
      cancelled_by_practitioner_id: null,
      cancelled_reason: PREPARED_CHARGE_EXPIRED_REASON,
    })
    .eq("studio_id", scope.studioId);
  if ("attemptId" in scope) query = query.eq("id", scope.attemptId);
  else if ("sessionId" in scope) query = query.eq("session_id", scope.sessionId);
  else query = query.eq("appointment_id", scope.appointmentId).eq("charge_reason", scope.chargeReason);
  const { data, error } = await query.eq("status", "ready").lte("created_at", preparedChargeCutoff(now)).select("id");
  if (error) {
    console.error(JSON.stringify({ event: "prepared_charge_expiry_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return { ok: false };
  }
  return { ok: true, expired: (data ?? []).length };
}
