import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { pilotConsentMask } from "./appointment-sms-copy";
import { RENEWAL_REQUIRED_VERSIONS, type SmsConsentPurpose } from "./consent-ledger";

type Scope = { studioId: string; phone: string; clientId?: string | null; appointmentId?: string | null };
type Binding =
  | { ok: true }
  | { ok: false; reason: "needs_fresh_consent" | "needs_renewed_consent" | "permission_read_failed" };

export async function checkCurrentConsent(admin: SupabaseClient, scope: Scope, purpose: SmsConsentPurpose, smsType?: SmsType): Promise<Binding> {
  const failed = { ok: false, reason: "permission_read_failed" } as const;
  if (!scope.studioId || !scope.phone || Boolean(scope.appointmentId) === Boolean(scope.clientId)) return failed;
  try {
    const { data: version, error } = await admin.rpc("sms_client_consent_version", {
      p_studio_id: scope.studioId,
      p_phone: scope.phone,
      p_purpose: purpose,
      ...(scope.appointmentId ? { p_appointment_id: scope.appointmentId } : { p_client_id: scope.clientId }),
    });
    if (error || typeof version !== "string") return failed;
    if (version === "") return { ok: false, reason: "needs_fresh_consent" };
    if (!/^[a-z0-9_]{1,64}$/.test(version) || version === "legacy_client_row_v1") return failed;
    if (version.startsWith("appointment_sms_pilot")) {
      const mask = pilotConsentMask(version);
      if (!mask) return failed;
      const required = purpose === "appointment_confirmations"
        ? (smsType === "confirmation" || smsType === undefined ? 1 : 0)
        : smsType === "reminder_24h" ? 2 : smsType === "reminder_2h" ? 4 : 0;
      if (!(required & mask)) return { ok: false, reason: "needs_fresh_consent" };
    }
    return RENEWAL_REQUIRED_VERSIONS.includes(version)
      ? { ok: false, reason: "needs_renewed_consent" }
      : { ok: true };
  } catch {
    return failed;
  }
}
