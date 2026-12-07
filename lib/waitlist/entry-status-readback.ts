import { createClient } from "@/lib/supabase/server";

export type EntryStatusReadback = { known: true; status: string | null } | { known: false };

export async function readEntryStatus(studioId: string, entryId: string): Promise<EntryStatusReadback> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("new_client_waitlist_entries")
      .select("status")
      .eq("studio_id", studioId)
      .eq("id", entryId)
      .maybeSingle();
    if (error) return { known: false };
    return { known: true, status: typeof data?.status === "string" ? data.status : null };
  } catch {
    return { known: false };
  }
}
