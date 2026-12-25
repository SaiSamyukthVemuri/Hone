import "server-only";
import { missingFunction, type VisitInsurance } from "@/lib/insurance/visit-insurance";
import { dbFailureCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";

export async function visitCopay(studioId: string, appointmentId: string): Promise<VisitInsurance> {
  let failure: unknown = null;
  try {
    const { data, error } = await createAdminClient().rpc("insurance_visit_copay", { p_studio_id: studioId, p_appointment_id: appointmentId });
    if (error && missingFunction(error)) return null;
    if (!error) {
      const row = (Array.isArray(data) ? data[0] : data) as { covered: boolean; copay_cents: number | null } | null | undefined;
      return row?.covered === true ? { copayCents: row.copay_cents } : null;
    }
    failure = error;
  } catch (thrown) {
    failure = thrown;
  }
  console.error(JSON.stringify({ event: "insurance_copay_unreadable", code: dbFailureCode(failure) }));
  return "unreadable";
}
