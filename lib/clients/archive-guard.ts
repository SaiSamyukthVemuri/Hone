import type { SupabaseClient } from "@supabase/supabase-js";

export type UpcomingVisitCheck =
  | { ok: true; count: number; next: Array<{ id: string; starts_at: string }> }
  | { ok: false };

export const UPCOMING_VISITS_LISTED = 5;

export const ARCHIVED_CLIENT_BOOKING_MESSAGE = "This client is archived. Unarchive them first.";
export const ARCHIVE_CHECK_FAILED_MESSAGE = "Could not check this client's upcoming appointments, so nothing was archived. Try again.";

export function archiveBlockedMessage(count: number): string {
  return count === 1
    ? "This client has 1 upcoming appointment. Cancel it, or wait until it is over, before archiving."
    : `This client has ${count} upcoming appointments. Cancel them, or wait until they are over, before archiving.`;
}

// Constraint: the untyped client reports an embedded to-one row as an array, while the API returns an object.
export function isArchivedClient(embedded: unknown): boolean {
  const row = (Array.isArray(embedded) ? embedded[0] : embedded) as { archived_at?: string | null } | null | undefined;
  return row?.archived_at != null;
}

// Security: callers pass the signed-in staff member's own client, and a failed read must refuse the archive.
export async function upcomingVisitsBlockingArchive(
  db: Pick<SupabaseClient, "from">,
  studioId: string,
  clientId: string,
): Promise<UpcomingVisitCheck> {
  const { data, error, count } = await db
    .from("appointments")
    .select("id, starts_at", { count: "exact" })
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "confirmed")
    .gt("starts_at", new Date().toISOString())
    .order("starts_at", { ascending: true })
    .limit(UPCOMING_VISITS_LISTED);
  if (error || !Array.isArray(data) || typeof count !== "number") return { ok: false };
  return { ok: true, count, next: data };
}
