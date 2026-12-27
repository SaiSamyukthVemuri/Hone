import "server-only";
import type { createClient } from "@/lib/supabase/server";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";

type Db = Awaited<ReturnType<typeof createClient>>;
type Visit = { status: string; starts_at: string; ends_at: string };
export type OpenChart = { created_at: string; appointment_id: string | null; appointments: Visit | Visit[] | null };

const VISIT_SLACK_MS = 30 * 60_000;
const NO_VISIT_MS = 90 * 60_000;
const READ_TIMEOUT_MS = 1_500;
const NEWEST_CHARTS = 20;

// Constraint: a forgotten Finish chart must not keep a person quiet, so every open chart runs out by itself.
export function isTreating(openCharts: readonly OpenChart[], nowMs: number): boolean {
  return openCharts.some((chart) => {
    if (!chart.appointment_id) {
      const age = nowMs - Date.parse(chart.created_at);
      return age >= 0 && age <= NO_VISIT_MS;
    }
    const visit = Array.isArray(chart.appointments) ? chart.appointments[0] : chart.appointments;
    return visit?.status === "confirmed" && nowMs >= Date.parse(visit.starts_at) - VISIT_SLACK_MS && nowMs <= Date.parse(visit.ends_at) + VISIT_SLACK_MS;
  });
}

// Constraint: an unknown answer is "not treating", so a failed read never silences a sound.
export async function readTreating(db: Db, studioId: string, practitionerId: string, nowMs = Date.now()): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("sessions")
      .select("created_at, appointment_id, appointments(status, starts_at, ends_at)")
      .eq("studio_id", studioId)
      .eq("performed_by_practitioner_id", practitionerId)
      .is("deleted_at", null)
      .is("chart_completed_at", null)
      .order("created_at", { ascending: false })
      .limit(NEWEST_CHARTS)
      .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
    if (!error) return isTreating((data ?? []) as unknown as OpenChart[], nowMs);
    safeLog.warn("[treatment-quiet]", { event: "treatment_state_read_failed", code: dbErrorCode(error) });
  } catch (thrown) {
    safeLog.warn("[treatment-quiet]", { event: "treatment_state_read_failed", code: thrownErrorClass(thrown) });
  }
  return false;
}
