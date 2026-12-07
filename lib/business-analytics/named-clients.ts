import { type Figure, type ReadFailure } from "./figure";
import { compareClients, type ClientRow } from "./visit-metrics";

export const NAMED_LIST_SIZE = 5;

export type ClientFigure = {
  clientId: string;
  periodVisits: number;
  periodPaidCents: number | null;
  averageGapDays: number | null;
};

export type NamedRow = { rowKey: string; name: string; periodVisits: number; periodPaidCents: number | null; averageGapDays: number | null };

export type NamedClients = {
  seen: number;
  notListed: number;
  spenders: Figure<NamedRow[]>;
  mostVisits: NamedRow[];
  frequentReturns: Figure<NamedRow[]>;
  fewerThanTwoDates: number | null;
  highestSpend: NamedRow | null;
};

export function usableName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
}

export type NameLookup = { ok: true; names: ReadonlyMap<string, string> } | { ok: false };

export function rankNamedClients(args: {
  figures: readonly ClientFigure[];
  seen: number;
  lookup: NameLookup;
  moneyFailure: ReadFailure | null;
  historyFailure: ReadFailure | null;
}): Figure<NamedClients> {
  if (!args.lookup.ok) return { available: false, reason: "read_failed" };
  const names = args.lookup.names;
  const listable: Array<ClientRow & { gap: number | null; paid: number | null }> = [];
  for (const f of args.figures) {
    if (f.periodVisits < 1) continue;
    const name = usableName(names.get(f.clientId));
    if (name === null) continue;
    listable.push({ clientId: f.clientId, name, periodVisits: f.periodVisits, periodPaidCents: f.periodPaidCents, lifetimePaidCents: null, averageGapDays: f.averageGapDays, lastVisitDate: null, gap: f.averageGapDays, paid: f.periodPaidCents });
  }
  const take = (rows: ClientRow[], prefix: string): NamedRow[] =>
    rows.slice(0, NAMED_LIST_SIZE).map((r, i) => ({ rowKey: `${prefix}-${i + 1}`, name: r.name, periodVisits: r.periodVisits, periodPaidCents: r.periodPaidCents, averageGapDays: r.averageGapDays }));

  const bySpend = take([...listable].sort(compareClients("spend")), "spend");
  const spenders: Figure<NamedRow[]> = args.moneyFailure !== null ? { available: false, reason: args.moneyFailure } : { available: true, value: bySpend };
  const mostVisits = take([...listable].sort(compareClients("visits")), "visits");
  const withGap = listable.filter((r) => r.gap !== null);
  const frequentReturns: Figure<NamedRow[]> = args.historyFailure !== null ? { available: false, reason: args.historyFailure } : { available: true, value: take(withGap.sort(compareClients("interval")), "returns") };
  const top = args.moneyFailure === null ? bySpend[0] : undefined;

  return {
    available: true,
    value: {
      seen: args.seen,
      notListed: Math.max(0, args.seen - listable.length),
      spenders,
      mostVisits,
      frequentReturns,
      fewerThanTwoDates: args.historyFailure === null ? listable.length - withGap.length : null,
      highestSpend: top && top.periodPaidCents !== null ? top : null,
    },
  };
}
