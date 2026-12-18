import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { handoverEligibleTargets } from "@/lib/appointments/handover";

export type HandoverTeammate = { id: string; displayName: string };

export async function loadHandoverTeammates(
  supabase: SupabaseClient,
  studioId: string,
  appointment: { practitionerId: string | null; serviceId: string | null },
): Promise<HandoverTeammate[] | null> {
  let eligible: Set<string> | null = null;
  if (appointment.serviceId) {
    const [studio, listed] = await Promise.all([
      supabase.from("studios").select("practitioner_capacity_enabled").eq("id", studioId).maybeSingle(),
      supabase.from("service_practitioners").select("practitioner_id").eq("service_id", appointment.serviceId),
    ]);
    if (studio.error || !studio.data || listed.error) return null;
    eligible = handoverEligibleTargets({
      capacityEnabled: studio.data.practitioner_capacity_enabled === true,
      serviceId: appointment.serviceId,
      servicePractitionerIds: (listed.data ?? []).map((r) => r.practitioner_id as string),
    });
  }
  const { data, error } = await supabase
    .from("practitioners")
    .select("id, display_name, role")
    .eq("studio_id", studioId)
    .eq("active", true)
    .in("role", ["owner", "practitioner"]);
  if (error) return null;
  return (data ?? [])
    .filter((p) => p.id !== appointment.practitionerId && (eligible === null || eligible.has(p.id as string)))
    .map((p) => ({ id: p.id as string, displayName: ((p.display_name as string | null)?.trim() || "Unnamed practitioner") }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export type HandoverLogEntry = {
  id: string;
  createdAt: string;
  actorPractitionerId: string;
  previousPractitionerId: string | null;
  newPractitionerId: string;
};

export async function loadHandoverLog(
  supabase: SupabaseClient,
  studioId: string,
  appointmentId: string,
): Promise<HandoverLogEntry[]> {
  try {
    const { data, error } = await supabase
      .from("appointment_handovers")
      .select("id, created_at, actor_practitioner_id, previous_practitioner_id, new_practitioner_id")
      .eq("studio_id", studioId)
      .eq("appointment_id", appointmentId)
      .order("created_at", { ascending: true });
    if (error) return [];
    return (data ?? []).map((r) => ({
      id: r.id as string,
      createdAt: r.created_at as string,
      actorPractitionerId: r.actor_practitioner_id as string,
      previousPractitionerId: (r.previous_practitioner_id as string | null) ?? null,
      newPractitionerId: r.new_practitioner_id as string,
    }));
  } catch {
    return [];
  }
}

export async function loadPractitionerNames(supabase: SupabaseClient, studioId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const { data, error } = await supabase.from("practitioners").select("id, display_name").eq("studio_id", studioId);
    if (error) return out;
    for (const p of data ?? []) out.set(p.id as string, ((p.display_name as string | null)?.trim() || "A teammate"));
  } catch {
  }
  return out;
}
