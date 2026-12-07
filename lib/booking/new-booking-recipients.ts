import type { SupabaseClient } from "@supabase/supabase-js";

export type StaffRecipient = {
  id: string;
  user_id?: string | null;
  display_name: string | null;
  email: string | null;
};

export function newBookingEmailRecipients(
  assigned: StaffRecipient | null,
  owners: readonly StaffRecipient[],
): StaffRecipient[] {
  const people = new Set<string>();
  const mailboxes = new Set<string>();
  const out: StaffRecipient[] = [];
  for (const r of [assigned, ...owners]) {
    const mailbox = r?.email?.trim().toLowerCase();
    if (!r || !mailbox) continue;
    const person = r.user_id ?? r.id;
    if (people.has(person) || mailboxes.has(mailbox)) continue;
    people.add(person);
    mailboxes.add(mailbox);
    out.push(r);
  }
  return out;
}

export async function loadActiveOwners(admin: SupabaseClient, studioId: string): Promise<StaffRecipient[]> {
  const { data, error } = await admin
    .from("practitioners")
    .select("id, user_id, display_name, email")
    .eq("studio_id", studioId)
    .eq("role", "owner")
    .eq("active", true);
  if (error || !Array.isArray(data)) throw new Error("owners_read_failed");
  return data as StaffRecipient[];
}
