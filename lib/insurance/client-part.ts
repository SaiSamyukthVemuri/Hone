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

type Standing = { waiting: string[]; answered: string[]; of: Map<string, Claim[]> };
async function standing(db: Db, studioId: string, ids: readonly string[]): Promise<Standing | null> {
  const waiting = await waitingForInsurer(db, studioId, ids);
  if (!waiting) return null;
  const claims = (await rows<Claim>(db, "insurance_claims", "appointment_id, status, charge_minor, client_minor", studioId, ids)).filter((c) => c.status !== "corrected");
  const of = Map.groupBy(claims, (c) => c.appointment_id);
  const closedWithShare = ids.filter((id) => of.get(id)?.every((c) => c.status === "closed") && of.get(id)!.some((c) => c.client_minor !== null));
  const selfPay = new Set((closedWithShare.length === 0 ? [] : await rows<{ appointment_id: string; coverage: string }>(db, "insurance_visits", "appointment_id, coverage", studioId, closedWithShare)).filter((v) => v.coverage === "self_pay").map((v) => v.appointment_id));
  const held: string[] = [], answered: string[] = [];
  for (const id of ids) {
    const mine = of.get(id) ?? [], decided = mine.filter((c) => c.status === "answered" || c.status === "denied" || (c.status === "closed" && c.client_minor !== null && !selfPay.has(id)));
    if (waiting.has(id) || mine.some((c) => OPEN.has(c.status)) || (decided.length > 0 && decided.every((c) => c.client_minor === null))) held.push(id);
    else if (decided.length > 0) answered.push(id);
  }
  return { waiting: held, answered, of };
}

const unreadable = (code: string): null => {
  console.error(JSON.stringify({ event: "insurance_client_part_unreadable", code }));
  return null;
};

// Constraint: absent means no insurer's part, and null means it could not be read.
export async function clientParts(db: Db, studioId: string, visits: readonly string[]): Promise<ReadonlyMap<string, ClientPart> | null> {
  const ids = [...new Set(visits)], out = new Map<string, ClientPart>();
  if (ids.length === 0) return out;
  try {
    const found = await standing(db, studioId, ids);
    if (!found) return null;
    const { answered, of } = found;
    for (const id of found.waiting) out.set(id, "waiting");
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
    return unreadable(dbFailureCode(thrown));
  }
}

// Constraint: the whole share, before payments. "none" means the claims leave it all to the client.
export async function clientShare(db: Db, studioId: string, visitId: string): Promise<ClientPart | "none" | null> {
  try {
    const found = await standing(db, studioId, [visitId]);
    if (!found) return null;
    if (found.waiting.length > 0) return "waiting";
    const shares = (found.of.get(visitId) ?? []).flatMap((c) => (c.client_minor === null ? [] : [c.client_minor]));
    return found.answered.length === 0 || shares.length === 0 ? "none" : Math.min(...shares);
  } catch (thrown) {
    return unreadable(dbFailureCode(thrown));
  }
}
