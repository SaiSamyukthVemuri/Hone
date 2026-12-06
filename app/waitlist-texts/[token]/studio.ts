import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// The studio's id and name for a re-consent link the token already resolved. Nothing else is read.
export function readReconsentStudio(db: SupabaseClient) {
  return async (studioId: string): Promise<{ id: string; name: string | null } | null> => {
    const { data, error } = await db.from("studios").select("id, name").eq("id", studioId).maybeSingle();
    if (error || !data) return null;
    return data as { id: string; name: string | null };
  };
}
