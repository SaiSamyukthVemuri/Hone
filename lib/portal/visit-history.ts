import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type PastVisit = {
  startsAt: string;
  minutes: number;
  status: "completed" | "cancelled";
  serviceId: string | null;
  serviceName: string;
};

export async function getRecentPortalVisits(studioId: string, clientId: string): Promise<PastVisit[] | null> {
  try {
    const { data, error } = await createAdminClient()
      .from("appointments")
      .select("starts_at,duration_minutes,status,service_id,service:services!appointments_service_same_studio_fk(name)")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .in("status", ["completed", "cancelled"])
      .order("starts_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(20);
    if (error || !data) return null;
    return data.map(row => ({
      startsAt: row.starts_at,
      minutes: row.duration_minutes,
      status: row.status,
      serviceId: row.service_id,
      serviceName: (Array.isArray(row.service) ? row.service[0] : row.service)?.name || "Appointment",
    }));
  } catch {
    return null;
  }
}
