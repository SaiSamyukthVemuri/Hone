import { deskEntryAvailable, type EntrySupabase } from "@/lib/desk/entry";

export async function receptionistOnlyLandsOnDesk(supabase: EntrySupabase, userId: string): Promise<boolean> {
  if (!(await deskEntryAvailable(supabase, userId))) return false;
  try {
    const r = await supabase.from("practitioners").select("id").eq("user_id", userId).eq("active", true).limit(1);
    return !r.error && (r.data ?? []).length === 0;
  } catch {
    return false;
  }
}
