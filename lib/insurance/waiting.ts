import "server-only";
import { missingFunction } from "@/lib/insurance/visit-insurance";
import { dbFailureCode } from "@/lib/logging/error-class";

type Db = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };
export type WaitingVisits = { ok: true; visits: ReadonlySet<string> } | { ok: false };

export async function waitingForInsurer(db: unknown, studioId: string, visits: string[]): Promise<WaitingVisits> {
  if (visits.length === 0) return { ok: true, visits: new Set() };
  let failure: unknown = null;
  try {
    const { data, error } = await (db as Db).rpc("insurance_waiting_visits", { p_studio_id: studioId, p_appointment_ids: visits });
    if (error && missingFunction(error)) return { ok: true, visits: new Set() };
    if (!error && Array.isArray(data)) {
      return { ok: true, visits: new Set(data.map((x) => (typeof x === "string" ? x : String((x as Record<string, unknown>).insurance_waiting_visits ?? "")))) };
    }
    failure = error;
  } catch (thrown) {
    failure = thrown;
  }
  console.error(JSON.stringify({ event: "insurance_waiting_unreadable", code: dbFailureCode(failure) }));
  return { ok: false };
}
