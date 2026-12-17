import type { createClient } from "@/lib/supabase/server";

type ServerClient = Awaited<ReturnType<typeof createClient>>;

export type ArchiveBlockingAppointment = { id: string; starts_at: string };

export type ArchiveGuardResult =
  | { ok: true; appointments: ArchiveBlockingAppointment[] }
  | { ok: false };

export const ARCHIVE_BLOCKING_STATUSES = ["confirmed"] as const;
export const ARCHIVE_BLOCKING_LIST_LIMIT = 20;
export const ARCHIVE_UPCOMING_VISITS_DB_CODE = "P7A01";

export async function futureAppointmentsBlockingArchive(
  supabase: ServerClient,
  studioId: string,
  clientId: string,
  nowIso: string,
): Promise<ArchiveGuardResult> {
  const { data, error } = await supabase
    .from("appointments")
    .select("id, starts_at")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .in("status", [...ARCHIVE_BLOCKING_STATUSES])
    .gt("starts_at", nowIso)
    .order("starts_at", { ascending: true })
    .limit(ARCHIVE_BLOCKING_LIST_LIMIT);
  if (error || !Array.isArray(data)) return { ok: false };
  return {
    ok: true,
    appointments: (data as ArchiveBlockingAppointment[]).map((a) => ({ id: a.id, starts_at: a.starts_at })),
  };
}
