import { createClient } from "@/lib/supabase/server";
import { loadLastChartedTreatmentsForClients } from "@/lib/sessions/last-treatment-loader";
import {
  buildAppointmentPrepMemory,
  prepMemoryInputFromTreatment,
  type AppointmentPrepMemory,
} from "@/lib/sessions/appointment-prep-memory";

export type PrepMemoryResult =
  | { status: "loaded"; memory: AppointmentPrepMemory }
  | { status: "none" }
  | { status: "unavailable" };

export type PrepMemoryReadOutcome = PrepMemoryResult | { status: "not_found" };

export async function readAppointmentPrepMemory(
  appointmentId: string,
  studioId: string,
): Promise<PrepMemoryReadOutcome> {
  if (typeof appointmentId !== "string" || appointmentId.length === 0 || !studioId) {
    return { status: "unavailable" };
  }
  const studio = { id: studioId };

  try {
    const supabase = await createClient();

    const { data, error } = await supabase
      .from("appointments")
      .select("id, studio_id, client_id, starts_at")
      .eq("id", appointmentId)
      .eq("studio_id", studio.id)
      .maybeSingle();

    if (error) return { status: "unavailable" };
    if (!data) return { status: "not_found" };
    if (data.studio_id !== studio.id) return { status: "not_found" };

    const loads = await loadLastChartedTreatmentsForClients({
      studioId: studio.id,
      requests: [
        {
          requestKey: data.id,
          clientId: data.client_id,
          before: data.starts_at,
          excludeAppointmentId: data.id,
        },
      ],
    });

    const load = loads.get(data.id);
    if (!load) return { status: "unavailable" };
    if (load.unavailable) return { status: "unavailable" };
    if (!load.treatment) return { status: "none" };

    return {
      status: "loaded",
      memory: buildAppointmentPrepMemory(
        prepMemoryInputFromTreatment(load.treatment),
      ),
    };
  } catch {
    return { status: "unavailable" };
  }
}
