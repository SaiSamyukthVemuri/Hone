import type { createClient } from "@/lib/supabase/server";

type Db = Pick<Awaited<ReturnType<typeof createClient>>, "from">;

export async function countUpcomingAppointments(db: Db, studioId: string, practitionerId: string): Promise<number | null> {
  const { count, error } = await db
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("status", "confirmed")
    .gt("starts_at", new Date().toISOString());
  // Constraint: null means the count is unknown, and callers must never treat it as zero.
  return error ? null : count;
}

export function upcomingAppointmentsLabel(count: number): string {
  return `${count} upcoming appointment${count === 1 ? "" : "s"}`;
}
