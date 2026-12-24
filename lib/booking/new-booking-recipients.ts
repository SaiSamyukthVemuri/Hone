import type { SupabaseClient } from "@supabase/supabase-js";
import { dbErrorCode } from "@/lib/logging/error-class";

export type StaffRecipient = {
  id: string;
  display_name: string | null;
  email: string | null;
};

// Constraint: a visit Hone assigned to someone else still reaches the owner, who was told of every one before.
export async function newBookingEmailRecipients(
  admin: SupabaseClient,
  input: { studioId: string; assigned: StaffRecipient | null; assignedByHone: boolean },
): Promise<StaffRecipient[]> {
  let owners: StaffRecipient[] = [];
  if (input.assignedByHone) {
    const { data, error } = await admin
      .from("practitioners")
      .select("id, display_name, email")
      .eq("studio_id", input.studioId)
      .eq("role", "owner")
      .eq("active", true);
    if (error) {
      console.error(JSON.stringify({ event: "new_booking_owner_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    } else {
      owners = (data ?? []) as StaffRecipient[];
    }
  }
  const byMailbox = new Map<string, StaffRecipient>();
  for (const person of [input.assigned, ...owners]) {
    const mailbox = person?.email?.trim().toLowerCase();
    if (person && mailbox && !byMailbox.has(mailbox)) byMailbox.set(mailbox, person);
  }
  return [...byMailbox.values()];
}
