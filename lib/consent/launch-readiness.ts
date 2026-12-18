import "server-only";
import { createClient } from "@/lib/supabase/server";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export const LAUNCH_TREATMENT_CONSENT_FORM_TYPE = "treatment_consent" as const;

export const CONSENT_SETTINGS_HREF = "/settings/consent";

export type TreatmentConsentReadiness =
  | { ok: true; ready: boolean }
  | { ok: false };

export async function getTreatmentConsentReadiness(
  studioId: string,
): Promise<TreatmentConsentReadiness> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("consent_form_templates")
      .select("id")
      .eq("studio_id", studioId)
      .eq("form_type", LAUNCH_TREATMENT_CONSENT_FORM_TYPE)
      .eq("status", "active")
      .eq("is_live", true)
      .limit(1);
    if (error) {
      console.error(
        JSON.stringify({
          event: "treatment_consent_readiness_failed",
          code: dbErrorCode(error),
          timestamp: new Date().toISOString(),
        }),
      );
      return { ok: false };
    }
    return { ok: true, ready: (data ?? []).length > 0 };
  } catch (thrown) {
    console.error(
      JSON.stringify({
        event: "treatment_consent_readiness_unavailable",
        errorClass: thrownErrorClass(thrown),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false };
  }
}
