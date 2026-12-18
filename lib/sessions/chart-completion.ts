import "server-only";

import { createClient } from "@/lib/supabase/server";

export async function chartEditedAfterCompletion(sessionId: string, completedAt: string | null): Promise<boolean> {
  if (!completedAt) return false;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("session_chart_events")
    .select("id")
    .eq("session_id", sessionId)
    .eq("kind", "edited_after_completion")
    .eq("completion_at", completedAt)
    .limit(1);
  if (error) return false;
  return (data ?? []).length > 0;
}
