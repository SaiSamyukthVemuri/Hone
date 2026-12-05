import type { SupabaseClient } from "@supabase/supabase-js";

// HON-146 (Sam, 5 Dec): who is emailed about a No-preference booking.
//
// "Keep the owner notification and email without duplicating them when the
// owner is the assigned practitioner." 0421 assigns a No-preference booking to
// an eligible practitioner who can take the whole service, so it is no longer
// always the owner. The owner still hears about it:
//
//   * the in-app notification is ONE new_booking row. new_booking rows are
//     studio-wide (lib/notifications/owner-only-events.ts), so every owner and
//     the assigned practitioner each see it exactly once. Nothing here writes it.
//   * the email goes to the assigned practitioner AND to every active owner,
//     one per person. People are matched by user id; the address is a backstop,
//     so one mailbox never gets two copies.
//
// A booking for a NAMED practitioner is not covered: it emails that
// practitioner only, as before.

export type StaffRecipient = {
  id: string;
  user_id?: string | null;
  display_name: string | null;
  email: string | null;
};

/** The assigned practitioner first, then each active owner: one per person, only those with an address. */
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

/** The studio's active owners. Throws `owners_read_failed` on a failed read, so the caller can log it. */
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
