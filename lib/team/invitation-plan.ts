import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { InvitationRole, PendingInvitation } from "@/lib/types/database";
import { isLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";

export const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
export const EXPIRED_INVITATION_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;

export type OpenInvitation = Pick<PendingInvitation, "id" | "role" | "expires_at">;

// Constraint: an open row without expires_at predates 0447, so it is refused exactly as before the apply.
export type InvitationPlan =
  | { kind: "new" }
  | { kind: "replace_expired"; id: string }
  | { kind: "refresh"; id: string }
  | { kind: "refuse_pending"; role: InvitationRole };

export function planInvitation(open: OpenInvitation | null, role: InvitationRole, now: Date): InvitationPlan {
  if (!open) return { kind: "new" };
  if (open.expires_at == null) return { kind: "refuse_pending", role: open.role };
  if (!isLivePendingInvitation(open, now)) return { kind: "replace_expired", id: open.id };
  if (open.role === role) return { kind: "refresh", id: open.id };
  return { kind: "refuse_pending", role: open.role };
}

export type InvitationFields = {
  studioId: string;
  email: string;
  invitedBy: string;
  role: InvitationRole;
  displayName: string | null;
};

export type InvitationWrite =
  | { ok: true }
  | { ok: false; step: "expire" | "insert" | "refresh"; error: PostgrestError }
  | { ok: false; step: "refresh"; error: null };

type Db = Pick<SupabaseClient, "from">;

export async function readOpenInvitation(
  supabase: Db,
  studioId: string,
  email: string,
): Promise<{ data: OpenInvitation | null; error: PostgrestError | null }> {
  const { data, error } = await supabase
    .from("pending_invitations")
    .select("*")
    .eq("studio_id", studioId)
    .ilike("email", email)
    .eq("status", "pending")
    .maybeSingle();
  return { data: (data as OpenInvitation | null) ?? null, error };
}

export async function writeInvitation(
  supabase: Db,
  plan: Exclude<InvitationPlan, { kind: "refuse_pending" }>,
  fields: InvitationFields,
  now: Date,
): Promise<InvitationWrite> {
  if (plan.kind === "refresh") {
    const { data, error } = await supabase
      .from("pending_invitations")
      .update({ expires_at: new Date(now.getTime() + INVITATION_LIFETIME_MS).toISOString() })
      .eq("id", plan.id)
      .eq("studio_id", fields.studioId)
      .eq("status", "pending")
      .select("id");
    if (error) return { ok: false, step: "refresh", error };
    return data && data.length === 1 ? { ok: true } : { ok: false, step: "refresh", error: null };
  }
  if (plan.kind === "replace_expired") {
    const { error } = await supabase
      .from("pending_invitations")
      .update({ status: "expired" })
      .eq("id", plan.id)
      .eq("studio_id", fields.studioId)
      .eq("status", "pending");
    if (error) return { ok: false, step: "expire", error };
  }
  const { error } = await supabase.from("pending_invitations").insert({
    studio_id: fields.studioId,
    email: fields.email,
    invited_by: fields.invitedBy,
    role: fields.role,
    display_name: fields.displayName,
    status: "pending",
  });
  return error ? { ok: false, step: "insert", error } : { ok: true };
}

export type ListedInvitation = { invitation: PendingInvitation; expired: boolean };

// Constraint: every pending row is listed as before 0447; an expired one only while newest and under 30 days.
export function listTeamInvitations(rows: readonly PendingInvitation[], now: Date): ListedInvitation[] {
  const newest = new Map<string, PendingInvitation>();
  for (const row of rows) {
    const key = row.email.toLowerCase();
    const seen = newest.get(key);
    if (!seen || Date.parse(row.created_at) > Date.parse(seen.created_at)) newest.set(key, row);
  }
  const listed: ListedInvitation[] = [];
  for (const row of rows) {
    if (row.status === "pending") {
      listed.push({ invitation: row, expired: !isLivePendingInvitation(row, now) });
    } else if (row.status === "expired" && newest.get(row.email.toLowerCase()) === row) {
      const expiresAt = row.expires_at ? Date.parse(row.expires_at) : NaN;
      if (Number.isFinite(expiresAt) && now.getTime() - expiresAt < EXPIRED_INVITATION_SHOWN_MS) {
        listed.push({ invitation: row, expired: true });
      }
    }
  }
  return listed;
}
