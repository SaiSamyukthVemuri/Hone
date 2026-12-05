import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// HON-48 (0415) reads for the appointment page and the dashboard. Every read goes through the CALLER'S RLS
// client and FAILS SOFT: the app can deploy before 0415 is applied, and a read failure must never break the
// appointment page or the roster. A failed read shows nothing extra, it never claims a state.

export type HandoverTeammate = { id: string; displayName: string };

/**
 * Active owners and practitioners of the studio, other than the current assignee, who may take this
 * appointment's service (when the service names eligible practitioners, only those). Mirrors the command's
 * rule; the command re-checks it with availability and conflicts. Display names only, never an email.
 */
export async function loadHandoverTeammates(
  supabase: SupabaseClient,
  studioId: string,
  appointment: { practitionerId: string | null; serviceId: string | null },
): Promise<HandoverTeammate[] | null> {
  let eligible: Set<string> | null = null;
  if (appointment.serviceId) {
    const { data, error } = await supabase
      .from("service_practitioners")
      .select("practitioner_id")
      .eq("service_id", appointment.serviceId);
    if (error) return null;
    if ((data ?? []).length > 0) eligible = new Set((data ?? []).map((r) => r.practitioner_id as string));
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

export type ReadyForCheckoutMark = { appointmentId: string; markedAt: string; markedByPractitionerId: string };

/** Ready for checkout marks for the given appointments (members may read them). Empty on any failure. */
export async function loadReadyForCheckoutMarks(
  supabase: SupabaseClient,
  studioId: string,
  appointmentIds: string[],
): Promise<Map<string, ReadyForCheckoutMark>> {
  const out = new Map<string, ReadyForCheckoutMark>();
  if (appointmentIds.length === 0) return out;
  try {
    const { data, error } = await supabase
      .from("appointment_checkout_ready")
      .select("appointment_id, marked_at, marked_by_practitioner_id")
      .eq("studio_id", studioId)
      .in("appointment_id", appointmentIds);
    if (error) return out;
    for (const r of data ?? []) {
      out.set(r.appointment_id as string, {
        appointmentId: r.appointment_id as string,
        markedAt: r.marked_at as string,
        markedByPractitionerId: r.marked_by_practitioner_id as string,
      });
    }
  } catch {
    // fail soft
  }
  return out;
}

export type HandoverLogEntry = {
  id: string;
  createdAt: string;
  actorPractitionerId: string;
  previousPractitionerId: string | null;
  newPractitionerId: string;
};

/** The appointment's handover log. RLS returns rows to owners only; anyone else gets an empty list. */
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

/** Display names for the studio's practitioners (active or not), for the log and the Ready mark. */
export async function loadPractitionerNames(supabase: SupabaseClient, studioId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const { data, error } = await supabase.from("practitioners").select("id, display_name").eq("studio_id", studioId);
    if (error) return out;
    for (const p of data ?? []) out.set(p.id as string, ((p.display_name as string | null)?.trim() || "A teammate"));
  } catch {
    // fail soft
  }
  return out;
}
