import type { RevenueBook } from "./revenue";

export type OwedVisit = {
  readonly appointmentId: string;
  readonly clientId: string;
  readonly client: string;
  readonly date: string;
  readonly owedCents: number;
  readonly paidCents: number | null;
};

export type Outstanding = {
  readonly visits: readonly OwedVisit[];
  readonly unchecked: number;
  readonly complete: boolean;
  readonly limit?: { readonly checked: number; readonly since: string };
};

export type OutstandingRead = { readonly status: "off" } | { readonly status: "failed" } | ({ readonly status: "ok" } & Outstanding);

export type OwedClient = { readonly clientId: string; readonly client: string; readonly owedCents: number; readonly visits: readonly OwedVisit[] };

export const owedTotal = (visits: readonly OwedVisit[]): number => visits.reduce((n, v) => n + v.owedCents, 0);

export function owedByClient(visits: readonly OwedVisit[]): OwedClient[] {
  const by = new Map<string, OwedVisit[]>();
  for (const v of visits) by.set(v.clientId, [...(by.get(v.clientId) ?? []), v]);
  return [...by.entries()]
    .map(([clientId, list]) => ({ clientId, client: list[0]!.client, owedCents: owedTotal(list), visits: [...list].sort((a, b) => a.date.localeCompare(b.date)) }))
    .sort((a, b) => b.owedCents - a.owedCents || a.client.localeCompare(b.client) || (a.clientId < b.clientId ? -1 : 1));
}

// Constraint: a visit whose month is not loaded in full keeps an unknown paid amount, never zero.
export function withPayments(visits: readonly OwedVisit[], book: RevenueBook): OwedVisit[] {
  const exact = new Set(book.months.filter((m) => m.status === "exact").map((m) => m.month));
  const paid = new Map(book.entries.flatMap((e) => (e.appointmentId ? [[e.appointmentId, e.netCollectedCents] as const] : [])));
  return visits.map((v) => (v.paidCents !== null || !exact.has(v.date.slice(0, 7)) ? v : { ...v, paidCents: paid.get(v.appointmentId) ?? 0 }));
}
