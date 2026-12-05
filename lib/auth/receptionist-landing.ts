import { deskEntryAvailable, type EntrySupabase } from "@/lib/desk/entry";

// A repeat sign-in (no pending invitation left to reconcile) of a user who is ONLY a receptionist: the desk is their home. A user who also holds an
// active practitioner row keeps the practitioner landing. Flag off or any failed read: false, so sign-in is never blocked or sent somewhere wrong.
// Lives outside lib/desk on purpose: the desk source contract allows only the receptionist table there.
export async function receptionistOnlyLandsOnDesk(supabase: EntrySupabase, userId: string): Promise<boolean> {
  if (!(await deskEntryAvailable(supabase, userId))) return false;
  try {
    const r = await supabase.from("practitioners").select("id").eq("user_id", userId).eq("active", true).limit(1);
    return !r.error && (r.data ?? []).length === 0;
  } catch {
    return false;
  }
}
