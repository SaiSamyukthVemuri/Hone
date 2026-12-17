import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { InvitationRole, PendingInvitation } from "@/lib/types/database";
import { isLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { seatRefusalMessage } from "@/lib/team-seats/errors";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { dbErrorCode } from "@/lib/logging/error-class";

export const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
export const EXPIRED_INVITATION_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
export const INVITATION_HISTORY_ROWS = 200;
const PG_UNDEFINED_COLUMN = "42703";

export type OpenInvitation = Pick<PendingInvitation, "id" | "role" | "expires_at"> & { display_name?: string | null };

export function sameAddress(stored: string | null | undefined, email: string): boolean {
  return typeof stored === "string" && stored.trim().toLowerCase() === email.trim().toLowerCase();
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
    .eq("status", "pending");
  if (error) return { ok: false };
  const rows = (data ?? []) as Array<OpenInvitation & { email: string }>;
  return { ok: true, open: rows.find((row) => sameAddress(row.email, email)) ?? null };
}

function writeRefused(error: PostgrestError): InvitationWrite {
  const seatRefusal = error.code === PG_RAISE_EXCEPTION ? seatRefusalMessage(error) : null;
  if (seatRefusal) return { ok: false, reason: "refused", message: seatRefusal };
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
    if (refreshed.error) return writeRefused(refreshed.error);
    return refreshed.data && refreshed.data.length === 1 ? { ok: true } : { ok: false, reason: "changed" };
  }
  if (plan.kind === "replace_expired") {
    const expired = await supabase
      .from("pending_invitations")
      .update({ status: "expired" })
      .eq("id", plan.id)
      .eq("studio_id", fields.studioId)
      .eq("status", "pending");
    if (expired.error) return writeRefused(expired.error);
  }
  const inserted = await supabase.from("pending_invitations").insert({
    studio_id: fields.studioId,
    email: fields.email,
    invited_by: fields.invitedBy,
    role: fields.role,
    display_name: fields.displayName,
    status: "pending",
  });
  if (!inserted.error) return { ok: true };
  if (inserted.error.code !== PG_UNIQUE_VIOLATION) return writeRefused(inserted.error);
  const conflict = await readOpenInvitation(supabase, fields.studioId, fields.email);
  return { ok: false, reason: conflict.ok && conflict.open ? "duplicate_here" : "duplicate_elsewhere" };
}

// Constraint: before 0447 expires_at is missing (42703); only pending rows are shown then, as before.
export async function readTeamInvitations(
  supabase: Db,
  studioId: string,
  now: Date,
): Promise<{ ok: true; rows: PendingInvitation[] } | { ok: false; code: string }> {
  const [pending, history] = await Promise.all([
    supabase
      .from("pending_invitations")
      .select("*")
      .eq("studio_id", studioId)
      .eq("status", "pending")
      .order("created_at", { ascending: false }),
    supabase
      .from("pending_invitations")
      .select("*")
      .eq("studio_id", studioId)
      .neq("status", "pending")
      .gte("expires_at", new Date(now.getTime() - EXPIRED_INVITATION_SHOWN_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(INVITATION_HISTORY_ROWS),
  ]);
  if (pending.error) return { ok: false, code: dbErrorCode(pending.error) };
  if (history.error && history.error.code !== PG_UNDEFINED_COLUMN) return { ok: false, code: dbErrorCode(history.error) };
  return { ok: true, rows: [...(pending.data ?? []), ...(history.error ? [] : (history.data ?? []))] as PendingInvitation[] };
}

export type ListedInvitation = { invitation: PendingInvitation; expired: boolean };

// Constraint: every pending row is listed as before 0447; an expired one only while newest and under 30 days.
export function listTeamInvitations(rows: readonly PendingInvitation[], now: Date): ListedInvitation[] {
  const newest = new Map<string, PendingInvitation>();
  for (const row of rows) {
    const key = row.email.trim().toLowerCase();
    const seen = newest.get(key);
    if (!seen || Date.parse(row.created_at) > Date.parse(seen.created_at)) newest.set(key, row);
  }
  const listed: ListedInvitation[] = [];
  for (const row of rows) {
    if (row.status === "pending") {
      listed.push({ invitation: row, expired: !isLivePendingInvitation(row, now) });
    } else if (row.status === "expired" && newest.get(row.email.trim().toLowerCase()) === row) {
      const expiresAt = row.expires_at ? Date.parse(row.expires_at) : NaN;
      if (Number.isFinite(expiresAt) && now.getTime() - expiresAt < EXPIRED_INVITATION_SHOWN_MS) {
        listed.push({ invitation: row, expired: true });
      }
    }
  }
  return listed;
}
