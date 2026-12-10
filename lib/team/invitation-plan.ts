import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { InvitationRole, PendingInvitation } from "@/lib/types/database";
import { isLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { seatRefusalMessage } from "@/lib/team-seats/errors";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";

export const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
export const EXPIRED_INVITATION_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
// Constraint: no expires_at filter, so this works before 0447; 90 days covers 30 shown + 14 lifetime.
export const RECENT_INVITATION_HISTORY_MS = 90 * 24 * 60 * 60 * 1000;
export const RECENT_INVITATION_HISTORY_ROWS = 200;

export type OpenInvitation = Pick<PendingInvitation, "id" | "role" | "expires_at"> & { display_name?: string | null };

export function ilikeExact(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

// Constraint: an open row without expires_at predates 0447, so it is refused exactly as before the apply.
export type InvitationPlan =
  | { kind: "new" }
  | { kind: "replace_expired"; id: string }
  | { kind: "refresh"; id: string; displayName: string | null }
  | { kind: "refuse_pending"; role: InvitationRole };

export function planInvitation(open: OpenInvitation | null, role: InvitationRole, now: Date): InvitationPlan {
  if (!open) return { kind: "new" };
  if (open.expires_at == null) return { kind: "refuse_pending", role: open.role };
  if (!isLivePendingInvitation(open, now)) return { kind: "replace_expired", id: open.id };
  if (open.role === role) return { kind: "refresh", id: open.id, displayName: open.display_name ?? null };
  return { kind: "refuse_pending", role: open.role };
}

export type InvitationFields = {
  studioId: string;
  email: string;
  invitedBy: string;
  role: InvitationRole;
  displayName: string | null;
};

const PG_UNIQUE_VIOLATION = "23505";
const PG_RAISE_EXCEPTION = "P0001";
const PER_STUDIO_PENDING_INDEX = /pending_invitations_studio_email_pending_unique/;

export type InvitationWrite =
  | { ok: true }
  | { ok: false; reason: "changed" }
  | { ok: false; reason: "duplicate_here" }
  | { ok: false; reason: "duplicate_elsewhere" }
  | { ok: false; reason: "refused"; message: string };

type Db = Pick<SupabaseClient, "from">;

export async function readOpenInvitation(
  supabase: Db,
  studioId: string,
  email: string,
): Promise<{ ok: true; open: OpenInvitation | null } | { ok: false }> {
  const { data, error } = await supabase
    .from("pending_invitations")
    .select("*")
    .eq("studio_id", studioId)
    .ilike("email", ilikeExact(email))
    .eq("status", "pending")
    .maybeSingle();
  if (error) return { ok: false };
  return { ok: true, open: (data as OpenInvitation | null) ?? null };
}

function writeRefused(error: PostgrestError, duplicateMeansOpen: boolean): InvitationWrite {
  const seatRefusal = error.code === PG_RAISE_EXCEPTION ? seatRefusalMessage(error) : null;
  if (seatRefusal) return { ok: false, reason: "refused", message: seatRefusal };
  if (duplicateMeansOpen && error.code === PG_UNIQUE_VIOLATION) {
    return { ok: false, reason: PER_STUDIO_PENDING_INDEX.test(error.message) ? "duplicate_here" : "duplicate_elsewhere" };
  }
  return { ok: false, reason: "refused", message: userFacingDbFailure("send the invite", error, "team_invite_insert_failed") };
}

export async function writeInvitation(
  supabase: Db,
  plan: Exclude<InvitationPlan, { kind: "refuse_pending" }>,
  fields: InvitationFields,
  now: Date,
): Promise<InvitationWrite> {
  if (plan.kind === "refresh") {
    const refreshed = await supabase
      .from("pending_invitations")
      .update({
        expires_at: new Date(now.getTime() + INVITATION_LIFETIME_MS).toISOString(),
        display_name: fields.displayName,
      })
      .eq("id", plan.id)
      .eq("studio_id", fields.studioId)
      .eq("status", "pending")
      .select("id");
    if (refreshed.error) return writeRefused(refreshed.error, false);
    return refreshed.data && refreshed.data.length === 1 ? { ok: true } : { ok: false, reason: "changed" };
  }
  if (plan.kind === "replace_expired") {
    const expired = await supabase
      .from("pending_invitations")
      .update({ status: "expired" })
      .eq("id", plan.id)
      .eq("studio_id", fields.studioId)
      .eq("status", "pending");
    if (expired.error) return writeRefused(expired.error, false);
  }
  const inserted = await supabase.from("pending_invitations").insert({
    studio_id: fields.studioId,
    email: fields.email,
    invited_by: fields.invitedBy,
    role: fields.role,
    display_name: fields.displayName,
    status: "pending",
  });
  return inserted.error ? writeRefused(inserted.error, true) : { ok: true };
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
