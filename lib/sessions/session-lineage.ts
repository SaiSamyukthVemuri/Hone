import "server-only";
import { createClient } from "@/lib/supabase/server";

export class SessionLineageError extends Error {}

export async function assertSessionForClient(
  studioId: string,
  clientId: string,
  sessionId: string,
): Promise<void> {
  if (!studioId || !clientId || !sessionId) {
    throw new SessionLineageError("Treatment session not found.");
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select("id")
    .eq("id", sessionId)
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !data) {
    throw new SessionLineageError("Treatment session not found.");
  }
}

export async function liveReuseBlockIds(
  studioId: string,
  clientId: string,
  sessionId: string,
  blockIds: readonly string[],
): Promise<string[]> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("session_blocks")
      .select("id, sessions!inner(id)")
      .eq("studio_id", studioId)
      .eq("session_id", sessionId)
      .eq("sessions.client_id", clientId)
      .is("sessions.deleted_at", null)
      .neq("sessions.record_status", "void")
      .is("deleted_at", null)
      .in("id", blockIds)
      .limit(blockIds.length);
    return error || !data ? [] : data.map((row) => row.id);
  } catch {
    return [];
  }
}
