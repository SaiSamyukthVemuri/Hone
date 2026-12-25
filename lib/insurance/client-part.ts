import "server-only";
import { dbFailureCode } from "@/lib/logging/error-class";
import type { createClient } from "@/lib/supabase/server";
import { splitVisit, type Claim, type InsurancePayment } from "./claims";
import { loadVisitMoney, NOTHING } from "./claims-server";
import { waitingForInsurer } from "./waiting";

export type ClientPart = number | "waiting";
type Db = Awaited<ReturnType<typeof createClient>>;
const MISSING = new Set(["PGRST205", "42P01"]);
const OPEN = new Set(["draft", "ready", "submitted", "pending", "rejected"]);

async function rows<T>(db: Db, table: "insurance_claims" | "insurance_payments" | "insurance_visits", columns: string, studioId: string, visits: readonly string[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < visits.length; i += 80) {
    const { data, error } = await db.from(table).select(columns).eq("studio_id", studioId).in("appointment_id", visits.slice(i, i + 80)).limit(1000);
    if (error) { if (MISSING.has(error.code ?? "")) return []; throw error; }
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

// Constraint: absent means no insurer's part, and null means it could not be read.
export async function clientParts(db: Db, studioId: string, visits: readonly string[]): Promise<ReadonlyMap<string, ClientPart> | null> {
  const ids = [...new Set(visits)], out = new Map<string, ClientPart>();
  if (ids.length === 0) return out;
  const waiting = await waitingForInsurer(db, studioId, ids);
  if (!waiting) return null;
  try {
    const claims = (await rows<Claim>(db, "insurance_claims", "appointment_id, status, charge_minor, client_minor", studioId, ids)).filter((c) => c.status !== "corrected");
    const of = Map.groupBy(claims, (c) => c.appointment_id);
    const closedWithShare = ids.filter((id) => of.get(id)?.every((c) => c.status === "closed") && of.get(id)!.some((c) => c.client_minor !== null));
    const selfPay = new Set((closedWithShare.length === 0 ? [] : await rows<{ appointment_id: string; coverage: string }>(db, "insurance_visits", "appointment_id, coverage", studioId, closedWithShare)).filter((v) => v.coverage === "self_pay").map((v) => v.appointment_id));
    const answered: string[] = [];
    for (const id of ids) {
      const mine = of.get(id) ?? [], decided = mine.filter((c) => c.status === "answered" || c.status === "denied" || (c.status === "closed" && c.client_minor !== null && !selfPay.has(id)));
      if (waiting.has(id) || mine.some((c) => OPEN.has(c.status)) || (decided.length > 0 && decided.every((c) => c.client_minor === null))) out.set(id, "waiting");
      else if (decided.length > 0) answered.push(id);
    }
    if (answered.length === 0) return out;
    const [money, payments] = await Promise.all([
      loadVisitMoney(db, studioId, answered),
      rows<InsurancePayment>(db, "insurance_payments", "appointment_id, posted_minor, credit_minor, written_off_minor, reversed_at, credit_reviewed_at", studioId, answered),
    ]);
    for (const id of answered) {
      out.set(id, splitVisit(of.get(id)!, payments.filter((p) => p.appointment_id === id), money.get(id) ?? NOTHING).clientOwes);
    }
    return out;
  } catch (thrown) {
    console.error(JSON.stringify({ event: "insurance_client_part_unreadable", code: dbFailureCode(thrown) }));
    return null;
  }
}
