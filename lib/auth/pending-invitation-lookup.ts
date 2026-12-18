import type { SupabaseClient } from "@supabase/supabase-js";

export function invitationEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

export type PendingInvitationLookup = { id: string | null; failed: boolean };

// Security: exact equality on the normalised address, never a LIKE pattern built from user input.
export async function findPendingInvitationId(
  client: SupabaseClient,
  email: string,
): Promise<PendingInvitationLookup> {
  const { data, error } = await client
    .from("pending_invitations")
    .select("id")
    .eq("email", invitationEmailKey(email))
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) return { id: null, failed: true };
  return { id: (data as { id: string } | null)?.id ?? null, failed: false };
}
