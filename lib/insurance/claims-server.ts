import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";
import { splitVisit, type Claim, type ClaimEvent, type InsurancePayment, type VisitMoney, type VisitSplit } from "./claims";
import { loadVisits, type VisitWithStatus } from "./server";

const CLAIM = "id, appointment_id, client_id, case_id, payer_id, number, version, root_id, replaces_id, status, service_on, practitioner_id, lines, charge_minor, expected_minor, client_minor, money_currency, snapshot, missing, submitted_on, submitted_by, reference, reason, batch_id, revision";
const PAYMENT = "id, claim_id, root_id, appointment_id, reference, received_on, paid_minor, posted_minor, credit_minor, written_off_minor, recorded_at, reversed_at, reverse_reason, credit_reviewed_at, credit_note";
const PAGE = 1000;
type Db = Awaited<ReturnType<typeof createClient>>;
type Answer = { data: unknown; error: unknown };

function rows<T>(a: Answer, what: string): T[] {
  if (a.error) throw new Error(`Failed to load ${what}: ${dbErrorCode(a.error)}`);
  return (a.data ?? []) as T[];
}
async function chunks<T>(ids: readonly string[], size: number, read: (part: string[]) => PromiseLike<Answer>, what: string): Promise<T[]> {
  const unique = [...new Set(ids)], out: T[] = [];
  for (let i = 0; i < unique.length; i += size) out.push(...rows<T>(await read(unique.slice(i, i + size)), what));
  return out;
}

// Constraint: these are the visit's own records, added up in the database. Nothing here is a second total.
export async function loadVisitMoney(db: Db, studioId: string, ids: readonly string[]): Promise<Map<string, VisitMoney>> {
  const found = await chunks<{ appointment_id: string } & VisitMoney>(ids, 100, (part) => db.rpc("insurance_visit_money", { p_studio_id: studioId, p_appointment_ids: part }), "visit payments");
  return new Map(found.map(({ appointment_id, total, received, open }) => [appointment_id, { total, received, open }]));
}
export const NOTHING: VisitMoney = { total: null, received: 0, open: 0 };

export type ClaimWithMoney = Claim & { split: VisitSplit; payments: InsurancePayment[]; selfPay: boolean };
async function withMoney(db: Db, studioId: string, claims: Claim[]): Promise<ClaimWithMoney[]> {
  const visits = [...new Set(claims.map((c) => c.appointment_id))];
  const [money, payments, siblings, choices] = await Promise.all([
    loadVisitMoney(db, studioId, visits),
    chunks<InsurancePayment>(visits, 100, (part) => db.from("insurance_payments").select(PAYMENT).eq("studio_id", studioId).in("appointment_id", part).order("recorded_at").limit(PAGE), "insurance payments"),
    chunks<Claim>(visits, 100, (part) => db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).in("appointment_id", part).limit(PAGE), "claims"),
    chunks<{ appointment_id: string }>(claims.filter((c) => c.status === "closed").map((c) => c.appointment_id), 100, (part) => db.from("insurance_visits").select("appointment_id").eq("studio_id", studioId).eq("coverage", "self_pay").in("appointment_id", part), "visit choices"),
  ]);
  const selfPay = new Set(choices.map((v) => v.appointment_id));
  return claims.map((c) => {
    const mine = payments.filter((p) => p.appointment_id === c.appointment_id);
    return { ...c, payments: mine, selfPay: selfPay.has(c.appointment_id), split: splitVisit(siblings.filter((x) => x.appointment_id === c.appointment_id), mine, money.get(c.appointment_id) ?? NOTHING) };
  });
}

export type ClaimFilter = { from: string; to: string; payer?: string | null; practitioner?: string | null; client?: string | null };
export async function loadClaims(studioId: string, f: ClaimFilter): Promise<ClaimWithMoney[]> {
  const db = await createClient();
  const all: Claim[] = [];
  for (let page = 0; ; page += 1) {
    let q = db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).neq("status", "corrected").gte("service_on", f.from).lte("service_on", f.to);
    if (f.payer) q = q.eq("payer_id", f.payer);
    if (f.practitioner) q = q.eq("practitioner_id", f.practitioner);
    if (f.client) q = q.eq("client_id", f.client);
    const got = rows<Claim>(await q.order("service_on", { ascending: false }).order("id").range(page * PAGE, page * PAGE + PAGE - 1), "claims");
    all.push(...got);
    if (got.length < PAGE) break;
  }
  return withMoney(db, studioId, all);
}

export async function loadVisitClaims(studioId: string, visitId: string): Promise<ClaimWithMoney[]> {
  const db = await createClient();
  return withMoney(db, studioId, rows<Claim>(await db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).eq("appointment_id", visitId).neq("status", "corrected").order("number"), "claims"));
}

export type ClaimPage = { claim: ClaimWithMoney; versions: Claim[]; others: Claim[]; events: ClaimEvent[] };
export async function loadClaim(studioId: string, id: string): Promise<ClaimPage | null> {
  const db = await createClient();
  const [found] = rows<Claim>(await db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).eq("id", id).limit(1), "claim");
  if (!found) return null;
  const [claims, events, [claim]] = await Promise.all([
    db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).eq("appointment_id", found.appointment_id).order("version"),
    db.from("insurance_claim_events").select("id, claim_id, action, status, detail, source, actor_id, created_at").eq("studio_id", studioId).eq("root_id", found.root_id).order("id", { ascending: false }).limit(200),
    withMoney(db, studioId, [found]),
  ]);
  const all = rows<Claim>(claims, "claims");
  return { claim, versions: all.filter((c) => c.root_id === found.root_id), others: all.filter((c) => c.root_id !== found.root_id && c.status !== "corrected"), events: rows<ClaimEvent>(events, "claim history") };
}

// Constraint: only finished insured visits without a claim, whoever or whatever the page is filtered to.
export async function loadUnclaimed(studioId: string, f: ClaimFilter): Promise<VisitWithStatus[]> {
  const visits = (await loadVisits(studioId, { from: f.from, to: f.to, client: f.client ?? undefined }))
    .filter((v) => v.status === "completed" && v.coverage === "insurance" && v.case && (!f.payer || v.case.payer_id === f.payer) && (!f.practitioner || v.practitioner_id === f.practitioner));
  const db = await createClient();
  const claimed = new Set((await chunks<{ appointment_id: string }>(visits.map((v) => v.id), 100, (part) => db.from("insurance_claims").select("appointment_id").eq("studio_id", studioId).in("appointment_id", part), "claims")).map((c) => c.appointment_id));
  return visits.filter((v) => !claimed.has(v.id));
}

export type Batch = { id: string; from_day: string; to_day: string; payer_id: string | null; created_at: string; submitted_on: string | null; submitted_by: string | null; reference: string | null };
export async function loadBatches(studioId: string): Promise<Batch[]> {
  const db = await createClient();
  return rows<Batch>(await db.from("insurance_batches").select("id, from_day, to_day, payer_id, created_at, submitted_on, submitted_by, reference").eq("studio_id", studioId).order("created_at", { ascending: false }).limit(24), "month-end lists");
}
export async function loadBatchClaims(studioId: string, batchId: string): Promise<ClaimWithMoney[]> {
  const db = await createClient();
  return withMoney(db, studioId, rows<Claim>(await db.from("insurance_claims").select(CLAIM).eq("studio_id", studioId).eq("batch_id", batchId).order("number").limit(PAGE), "claims"));
}
