import type { Source, Statement } from "@/lib/commissions/book";
import { draftStatement, openBook, statementLines } from "@/lib/commissions/book";
import type { Visit } from "@/lib/commissions/engine";

export const AVA = "00000000-0000-4000-8000-00000000000a", BEN = "00000000-0000-4000-8000-00000000000b", STUDIO = "00000000-0000-4000-8000-000000000001";
export const TEAM = [{ id: AVA, name: "Ava Test", active: true }, { id: BEN, name: "Ben Test", active: true }];
export const SERVICES = [{ id: "s1", name: "Electrolysis 60", modality: "electrolysis" as const, active: true, price_cents: 15000 }];
const visit = (id: string, on: string, gross: number, who = AVA, x: Partial<Visit> = {}): Visit => ({
  id, on, at: `${on}T14:00:00Z`, status: "completed", elapsed: 60, booked: who, service_id: "s1", service: "Electrolysis 60", modality: "electrolysis", client_id: `client-${id}`, chart: [{ who, minutes: 60 }], set: null,
  events: [{ key: `card:${id}`, type: "payment", method: "card", of: null, at: `${on}T15:00:00Z`, on, gross, tax: null, bill: null, currency: "cad", confirmed: true }], ...x,
});
const rate = (id: string, who: string, bps: number) => ({ id, practitioner_id: who, version: 1, effective_from: "2026-01-01", effective_to: null, rules: [{ id: "all", for: { all: true as const }, pay: { type: "percent" as const, bps } }], created_at: "2026-01-01T00:00:00Z" });

export function source(): Source {
  const people = [{ who: AVA, minutes: 60 }, { who: BEN, minutes: 30 }];
  const base: Source = {
    settings: { enabled: true, tracks_from: "2026-01-01", period_kind: "month", period_anchor: "2024-01-01", practitioner_access: true, revision: 1, updated_at: "" }, today: "2026-05-15", fingerprint: "f", currency: "cad",
    visits: [visit("v1", "2026-04-02", 10000), visit("v2", "2026-05-02", 20000), visit("v3", "2026-05-03", 30000, BEN, { set: { version: 1, mode: "pool", pool_bps: 4000, split: "time", people } }), visit("v4", "2026-05-04", 5000, AVA, { chart: [] })],
    agreements: [rate("ga", AVA, 4000), rate("gb", BEN, 3700)],
    adjustments: [{ id: "x1", practitioner_id: AVA, currency: "cad", kind: "bonus", amount_cents: 5000, on: "2026-05-05", reason: "Covered a Saturday", reverses_id: null, created_at: "2026-05-05T10:00:00Z" }], statements: [],
  };
  const d = draftStatement(base, openBook(base), AVA, "cad", { start: "2026-04-01", end: "2026-04-30" });
  const s: Statement = { id: "00000000-0000-4000-8000-0000000000f1", practitioner_id: AVA, currency: "cad", period_start: d.period.start, period_end: d.period.end, earned_cents: d.earned, adjustment_cents: 0, brought_forward_cents: 0, due_cents: d.due, finalized_at: "2026-05-01T12:00:00Z", carried_into: null, payment: null, lines: statementLines(d) };
  return { ...base, statements: [s] };
}
/** What commission_own_source gives the server for one person. */
export function own(who: string): Source {
  const s = source();
  return { ...s, fingerprint: null, visits: s.visits.filter((v) => v.chart.some((p) => p.who === who) || v.set?.people.some((p) => p.who === who)).map((v) => ({ ...v, client_id: null })),
    agreements: s.agreements.filter((a) => a.practitioner_id === who), adjustments: s.adjustments.filter((a) => a.practitioner_id === who), statements: s.statements.filter((x) => x.practitioner_id === who) };
}
