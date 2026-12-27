import "server-only";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { dbErrorCode } from "@/lib/logging/error-class";
import { DEFAULT_CHARTED_SESSION_LIMIT } from "@/lib/sessions/charted-session";
import type { SessionWithLoadedEntries } from "@/lib/sessions/last-treatment-loader";
import { createClient } from "@/lib/supabase/server";

type StartClient = {
  id: string;
  name: string;
  preferred_name?: string | null;
  allergies: string | null;
  sessions: SessionWithLoadedEntries[];
  linked?: Array<{ id: string; appointment_id: string; deleted_at: string | null }>;
};

export async function getNewSessionContext(studioId: string, clientId: string, appointmentId: string | null) {
  const supabase = await createClient();
  const { data, error } = await readWithPreferredName((includePreferred) => {
    const query = supabase.from("clients")
      .select(`id, ${preferredNameColumn(includePreferred)}name, allergies,
        sessions!sessions_client_same_studio_fk(
          id, started_at, modality, record_status, deleted_at, next_session_note,
          electrolysis_entries(block_id, observation_chips, created_at, mode, deleted_at),
          laser_entries(deleted_at)
        )${appointmentId ? ", linked:sessions!sessions_client_same_studio_fk(id, appointment_id, deleted_at)" : ""}`)
      .eq("studio_id", studioId)
      .eq("id", clientId)
      .eq("sessions.studio_id", studioId)
      .is("sessions.deleted_at", null)
      .or("record_status.is.null,record_status.neq.void", { referencedTable: "sessions" })
      .order("started_at", { referencedTable: "sessions", ascending: false })
      .order("id", { referencedTable: "sessions", ascending: false })
      .limit(DEFAULT_CHARTED_SESSION_LIMIT, { referencedTable: "sessions" });

    // Constraint: even a void or empty chart outside the memory window can own this visit.
    if (appointmentId) {
      query.eq("linked.studio_id", studioId)
        .eq("linked.appointment_id", appointmentId)
        .is("linked.deleted_at", null)
        .order("started_at", { referencedTable: "linked", ascending: false })
        .limit(1, { referencedTable: "linked" });
    }
    return query.maybeSingle<StartClient>();
  });
  if (error) throw new Error(`Failed to load chart context: ${dbErrorCode(error)}`);
  if (!data) return null;
  if (!Array.isArray(data.sessions) || (appointmentId && !Array.isArray(data.linked))) {
    throw new Error("Incomplete chart context");
  }
  const { sessions, linked = [], ...client } = data;
  return { client, sessions, linked };
}
