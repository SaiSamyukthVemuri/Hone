import "server-only";

import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { createClient } from "@/lib/supabase/server";

const LEGACY_MODE_VALUES = ["thermo", "galv", "blend"] as const;
const LEGACY_MODES = LEGACY_MODE_VALUES.join(",");

export type ClientLastMachine = {
  profileId: string | null;
  deviceId: string | null;
  modeKey: string | null;
  thisVisit?: true;
  unnamed?: true;
};

export async function readClientLastMachine(clientId: string, scope: Scope = {}): Promise<ClientLastMachine | null> {
  const supabase = await createClient();
  let query = supabase
    .from("session_blocks")
    .select("machine_profile_id, studio_machine_id, machine_mode_key, mode, sessions!inner(client_id)")
    .eq("sessions.client_id", clientId);
  if (scope.sessionId) query = query.eq("session_id", scope.sessionId);
  const { data, error } = await query
    .is("sessions.deleted_at", null)
    .neq("sessions.record_status", "void")
    .is("deleted_at", null)
    .or(`machine_profile_id.not.is.null,mode.in.(${LEGACY_MODES})`)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return error.code === "42703" ? readLegacyOnlyLastMachine(clientId, scope) : null;
  if (!Array.isArray(data) || data.length === 0) return null;
  const r = data[0] as {
    machine_profile_id: string | null;
    studio_machine_id: string | null;
    machine_mode_key: string | null;
    mode: string | null;
  };
  const saved = r.machine_profile_id == null ? LEGACY_LAST : { profileId: r.machine_profile_id, deviceId: r.studio_machine_id, modeKey: r.machine_mode_key };
  return markVisit(saved, scope);
}

type Scope = { sessionId?: string };

const LEGACY_LAST: ClientLastMachine = { profileId: LEGACY_MACHINE_PROFILE_ID, deviceId: null, modeKey: null };

function markVisit(saved: ClientLastMachine, scope: Scope): ClientLastMachine {
  if (!scope.sessionId) return saved;
  return saved === LEGACY_LAST ? { ...saved, thisVisit: true, unnamed: true } : { ...saved, thisVisit: true };
}

async function readLegacyOnlyLastMachine(clientId: string, scope: Scope): Promise<ClientLastMachine | null> {
  const supabase = await createClient();
  let query = supabase
    .from("session_blocks")
    .select("mode, sessions!inner(client_id)")
    .eq("sessions.client_id", clientId);
  if (scope.sessionId) query = query.eq("session_id", scope.sessionId);
  const { data, error } = await query
    .is("sessions.deleted_at", null)
    .neq("sessions.record_status", "void")
    .is("deleted_at", null)
    .in("mode", [...LEGACY_MODE_VALUES])
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !Array.isArray(data) || data.length === 0) return null;
  return markVisit(LEGACY_LAST, scope);
}
