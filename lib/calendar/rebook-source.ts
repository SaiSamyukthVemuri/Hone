import "server-only";

import { isConsultationService } from "@/lib/booking/consultation";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isAppointmentUuid } from "@/lib/sessions/session-start-refusal";
import { createClient } from "@/lib/supabase/server";

export type CalendarRebookSource = {
  clientId: string;
  // Constraint: empty means the service must be chosen before a time can be searched.
  serviceId: string;
  durationMinutes: number;
  practitionerId: string | null;
};

type ConsultFields = Parameters<typeof isConsultationService>[0];

// Constraint: after a finished consultation the next visit is not assumed to be another one, so staff choose it.
export function consultationDone(status: string, service: ConsultFields | null): boolean {
  return status === "completed" && service !== null && isConsultationService(service);
}

export async function getCalendarRebookSource(
  studioId: string,
  appointmentId: string | undefined,
): Promise<CalendarRebookSource | null> {
  if (!isAppointmentUuid(appointmentId)) return null;

  const db = await createClient();
  const { data, error } = await db
    .from("appointments")
    .select("client_id, service_id, status, duration_minutes, practitioner_id, client:clients!inner(id), service:services!inner(id, name, modality)")
    .eq("studio_id", studioId)
    .eq("id", appointmentId)
    .eq("client.studio_id", studioId)
    .is("client.archived_at", null)
    .eq("service.studio_id", studioId)
    .eq("service.active", true)
    .maybeSingle();

  if (error) throw new Error(`Calendar rebook lookup failed: ${dbErrorCode(error)}`);
  if (!data?.service_id || !data.client_id) return null;
  return {
    clientId: data.client_id,
    serviceId: consultationDone(data.status, data.service as unknown as ConsultFields | null) ? "" : data.service_id,
    durationMinutes: data.duration_minutes,
    practitionerId: data.practitioner_id,
  };
}
