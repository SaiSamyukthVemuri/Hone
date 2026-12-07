import type { SupabaseClient } from "@supabase/supabase-js";

// The one way app code asks "is there a pending invitation for this address?".
//
// The address is visitor or owner input, so it must never become a LIKE pattern: `_`, `%` and `*` (PostgREST reads `*` as `%`) are legal in
// an email and would match other people's invitations. This is an exact equality on the normalised address instead. Every writer of
// pending_invitations stores the trimmed, lowercased address (team invite and the admin wizard), so equality on the lowercased key is the
// case-insensitive match the lower(email) unique index and the linking functions use. If a mixed-case row ever existed, the lookup would miss
// it and the login path would refuse signup: it fails closed, never open.
export function invitationEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

export type PendingInvitationLookup = { id: string | null; failed: boolean };

export async function findPendingInvitationId(
  client: SupabaseClient,
  email: string,
): Promise<PendingInvitationLookup> {
  const { data, error } = await client
    .from("pending_invitations")
    .select("id")
    .eq("email", invitationEmailKey(email))
    .eq("status", "pending")
    .maybeSingle();
  if (error) return { id: null, failed: true };
  return { id: (data as { id: string } | null)?.id ?? null, failed: false };
}
