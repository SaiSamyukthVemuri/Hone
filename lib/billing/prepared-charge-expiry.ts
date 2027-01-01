import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { PREPARED_CHARGE_EXPIRED_REASON, preparedChargeCutoff } from "@/lib/billing/prepared-charge-expiry-rule";

type Admin = ReturnType<typeof createAdminClient>;

export { PREPARED_CHARGE_TTL_MS, PREPARED_CHARGE_EXPIRED_REASON, preparedChargeCutoff, isPreparedChargeExpired } from "@/lib/billing/prepared-charge-expiry-rule";
export const PREPARED_CHARGE_EXPIRED_MESSAGE =
  "This prepared charge expired after 24 hours without being sent, so no charge was made. Prepare it again to collect the balance.";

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
