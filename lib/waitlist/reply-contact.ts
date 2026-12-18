import "server-only";
import { createClient } from "@/lib/supabase/server";
import { contactsFromRows, type ReplyContactMap } from "@/lib/waitlist/reply-contact-pure";

export async function loadReplyContacts(studioId: string, entryIds: readonly string[]): Promise<ReplyContactMap> {
  if (entryIds.length === 0) return { kind: "ok", byEntry: new Map() };
  try {
    const { data, error } = await (await createClient())
      .from("new_client_waitlist_entries")
      .select("id,email,phone")
      .eq("studio_id", studioId)
      .in("id", [...entryIds]);
    if (error || !Array.isArray(data)) return { kind: "unknown" };
    return contactsFromRows(entryIds, data as Array<Record<string, unknown>>);
  } catch {
    return { kind: "unknown" };
  }
}
