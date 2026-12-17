import { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;

export async function countUpcomingByPractitioner(
  studioId: string,
  practitionerIds: string[],
  client?: Db,
): Promise<Map<string, number | null>> {
  const supabase = client ?? (await createClient());
  const now = new Date().toISOString();
  const counts = await Promise.all(
    practitionerIds.map(async (id) => {
      const { count, error } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .eq("practitioner_id", id)
        .eq("status", "confirmed")
        .gt("starts_at", now);
      return [id, error ? null : (count ?? 0)] as const;
    }),
  );
  return new Map(counts);
}
