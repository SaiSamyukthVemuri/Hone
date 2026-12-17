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
