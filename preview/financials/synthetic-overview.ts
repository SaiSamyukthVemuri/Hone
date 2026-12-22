import type { OverviewReads } from "@/components/practice-finance/api";
import { addDays } from "@/lib/booking/tz";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { OutstandingRead } from "@/lib/practice-finance/outstanding";
import type { RevenueEntry } from "@/lib/practice-finance/revenue";
import { overviewRange, type RecordedPrice, type ServiceBookRead, type ServiceVisit, type VisitBucket } from "@/lib/practice-finance/service-book";

import type { SyntheticVisit } from "./synthetic";

export type ReadMode = "Working" | "Failed" | "Loading" | "Long history";

const CLIENTS = ["Wren Alder", "Juno Park", "Sol Marsh", "Indigo Hale", "Rue Castell", "Nova Quill", "Ash Verity", "Lark Dune", "Onyx Fenn", "Sage Orton", "Bay Winslow", "Fern Okada"];
const FUTURE = [{ service: "Electrolysis 30 min", cents: 7500, minutes: 30 }, { service: "Electrolysis 60 min", cents: 13500, minutes: 60 }, { service: "Electrolysis 45 min", cents: 10500, minutes: 45 }, { service: "Patch test", cents: null, minutes: 15 }];

function visit(v: { id: string; date: string; startsAt: string; bucket: VisitBucket; n: number; practitioner: string; service: string | null; minutes: number; cents: number | null; recorded?: RecordedPrice | null }): ServiceVisit {
  const cents = v.cents ?? 0;
  const booked = v.bucket !== "cancelled" && v.bucket !== "no_show";
  return {
    id: v.id, date: v.date, startsAt: v.startsAt, minutes: v.minutes, bucket: v.bucket, clientId: `client-${v.n % CLIENTS.length}`, client: CLIENTS[v.n % CLIENTS.length]!,
    practitionerId: v.practitioner, practitioner: v.practitioner, service: v.service, value: v.cents === null ? { cents: null, reason: "no_list_price" } : { cents: v.cents, basis: "list_price" },
    counted: { bookedCents: booked ? cents : 0, completedCents: v.bucket === "completed" ? cents : 0 }, recorded: v.recorded ?? null,
  };
}

export function syntheticServiceVisits(data: PracticeFinanceData, paid: readonly SyntheticVisit[], multi: boolean): ServiceVisit[] {
  const agreed = (priceCents: number): RecordedPrice => ({ basis: "agreed_fee", priceCents, taxCents: 0 });
  const out = paid.map((p, n) => {
    const list = n % 19 === 7 ? p.cents + 1500 : p.cents;
    return visit({ ...p, bucket: "completed", n, cents: list, recorded: agreed(n % 23 === 11 ? p.cents + 3000 : p.cents) });
  });
  if (data.activity.status === "available") {
    data.activity.appointments.filter((a) => a.status === "cancelled" || a.status === "no_show").forEach((a, n) => out.push(visit({ id: a.id, date: a.localDate, startsAt: a.startsAt, bucket: a.status as VisitBucket, n: n + 3, practitioner: a.practitioner, service: "Electrolysis 30 min", minutes: 30, cents: 7500 })));
  }
  if (paid.length === 0) return out;
  const today = data.todayLocal;
  [2, 5, 9, 26, 40].forEach((back, n) => { const date = addDays(today, -back); out.push(visit({ id: `unpaid-${n}`, date, startsAt: `${date}T16:00:00Z`, bucket: "completed", n: n * 2, practitioner: "Avery", service: "Electrolysis 60 min", minutes: 60, cents: 13500, recorded: agreed(13500) })); });
  [1, 3].forEach((back, n) => { const date = addDays(today, -back); out.push(visit({ id: `open-${n}`, date, startsAt: `${date}T19:00:00Z`, bucket: "past_open", n: n + 5, practitioner: "Avery", service: "Electrolysis 45 min", minutes: 45, cents: 10500 })); });
  for (let ahead = 0; ahead < 90; ahead += 1) {
    const date = addDays(today, ahead);
    if (new Date(`${date}T12:00:00Z`).getUTCDay() === 0) continue;
    const count = Math.max(ahead % 3 === 0 ? 1 : 0, (multi ? 5 : 3) - Math.floor(ahead / 16));
    for (let i = 0; i < count; i += 1) {
      const n = ahead * 5 + i, f = FUTURE[n % 31 === 4 ? 3 : n % 3]!;
      out.push(visit({ id: `next-${ahead}-${i}`, date, startsAt: `${date}T${String(20 + (i % 4)).padStart(2, "0")}:00:00Z`, bucket: "upcoming", n, practitioner: multi && i % 2 ? "Jordan" : "Avery", ...f }));
    }
  }
  return out;
}

function owedFrom(visits: readonly ServiceVisit[], entries: readonly RevenueEntry[]): OutstandingRead {
  const paid = new Map(entries.map((e) => [e.appointmentId, e.grossCollectedCents]));
  const owed = visits.flatMap((v) => {
    if (v.bucket !== "completed" || !v.recorded || v.recorded.basis === null || v.date < "2026-10-01") return [];
    const left = v.recorded.priceCents - (paid.get(v.id) ?? 0);
    return left > 0 ? [{ appointmentId: v.id, clientId: v.clientId!, client: v.client, date: v.date, owedCents: left, paidCents: null }] : [];
  });
  return { status: "ok", visits: owed, unchecked: owed.length > 0 ? 1 : 0, complete: true };
}

export function syntheticReads(data: PracticeFinanceData, paid: readonly SyntheticVisit[], multi: boolean, mode: ReadMode = "Working"): { reads: OverviewReads; loadServiceBook: (start: string, end: string) => Promise<ServiceBookRead>; loadOutstanding: () => Promise<OutstandingRead> } {
  const visits = syntheticServiceVisits(data, paid, multi).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const never = <T,>() => new Promise<T>(() => {});
  const service = (start: string, end: string): Promise<ServiceBookRead> => (mode === "Loading" ? never() : Promise.resolve(mode === "Failed" ? { ok: false, reason: "read_failed" } : { ok: true, book: { start, end, today: data.todayLocal, visits: visits.filter((v) => v.date >= start && v.date <= end) } }));
  const owed = (): Promise<OutstandingRead> => (mode === "Loading" ? never() : Promise.resolve(mode === "Failed" ? { status: "failed" } : mode === "Long history" ? { status: "ok", visits: [], unchecked: 0, complete: false, limit: { checked: 6000, since: "2025-03-14" } } : owedFrom(visits, data.revenue.entries)));
  const first = overviewRange(data.todayLocal);
  return { reads: { service: service(first.start, first.end), owed: owed() }, loadServiceBook: service, loadOutstanding: owed };
}
