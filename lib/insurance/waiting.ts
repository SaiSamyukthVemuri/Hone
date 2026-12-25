import "server-only";
import { missingFunction } from "@/lib/insurance/visit-insurance";
import { dbFailureCode } from "@/lib/logging/error-class";

type Db = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

// Constraint: null means it could not be read, which is never the same as "nobody waits".
export async function waitingForInsurer(db: unknown, studioId: string, visits: readonly string[]): Promise<ReadonlySet<string> | null> {
  if (visits.length === 0) return new Set();
  let failure: unknown = null;
  try {
    const { data, error } = await (db as Db).rpc("insurance_waiting_visits", { p_studio_id: studioId, p_appointment_ids: visits });
    if (error && missingFunction(error)) return new Set();
    if (!error && Array.isArray(data)) {
      return new Set(data.map((x) => (typeof x === "string" ? x : String((x as Record<string, unknown>).insurance_waiting_visits ?? ""))));
    }
    failure = error;
  } catch (thrown) {
    failure = thrown;
  }
  console.error(JSON.stringify({ event: "insurance_waiting_unreadable", code: dbFailureCode(failure) }));
  return null;
}
