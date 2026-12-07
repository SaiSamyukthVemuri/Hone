import type { SupabaseClient } from "@supabase/supabase-js";

export type ConsentStampResult =
  | { result: "stamped"; smsConsentAt: string; smsOptedOutAt: null }
  /** Another writer got there first, or a STOP landed: what is on record now. */
  | { result: "already_recorded"; smsConsentAt: string | null; smsOptedOutAt: string | null }
  | { result: "error"; code: string | null };

export async function stampPublicBookingConsent(
  admin: SupabaseClient,
  clientId: string,
  nowIso: string,
): Promise<ConsentStampResult> {
  try {
    const { data, error } = await admin
      .from("clients")
      .update({ sms_consent_at: nowIso, sms_consent_source: "public_booking" })
      .eq("id", clientId)
      .is("sms_consent_at", null)
      .is("sms_opted_out_at", null)
      .select("sms_consent_at");
    if (error) return { result: "error", code: error.code ?? null };
    if (Array.isArray(data) && data.length === 1) {
      return { result: "stamped", smsConsentAt: nowIso, smsOptedOutAt: null };
    }

    const { data: current, error: readErr } = await admin
      .from("clients")
      .select("sms_consent_at, sms_opted_out_at")
      .eq("id", clientId)
      .maybeSingle();
    if (readErr || !current) return { result: "error", code: readErr?.code ?? null };
    const row = current as { sms_consent_at: string | null; sms_opted_out_at: string | null };
    return {
      result: "already_recorded",
      smsConsentAt: row.sms_consent_at ?? null,
      smsOptedOutAt: row.sms_opted_out_at ?? null,
    };
  } catch {
    return { result: "error", code: null };
  }
}
