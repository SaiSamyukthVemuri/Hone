import "server-only";

type Db = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

export async function waitingForInsurer(db: unknown, studioId: string, visits: string[]): Promise<ReadonlySet<string>> {
  if (visits.length === 0) return new Set();
  try {
    const { data, error } = await (db as Db).rpc("insurance_waiting_visits", { p_studio_id: studioId, p_appointment_ids: visits });
    if (error || !Array.isArray(data)) return new Set();
    return new Set(data.map((x) => (typeof x === "string" ? x : String((x as Record<string, unknown>).insurance_waiting_visits ?? ""))));
  } catch {
    return new Set();
  }
}
