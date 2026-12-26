import { directoryMatchRank, matchesDirectoryQuery, normalizeDirectoryQuery } from "@/lib/clients/directory-search";
import { foldForSearch } from "@/lib/clients/name-search";
import { clientDisplayName } from "@/lib/clients/identity";

import { assembleClientInputs, statementCollectedCents, type AssembleInput } from "./statement-document-assemble";
import { buildStatementDocument } from "./statement-document";

export const DIRECTORY_MONTH_NOTE = "Visits in this month, by appointment date. A payment is counted with the visit it belongs to, not on the day it was made.";

export type DirectoryRow = {
  clientId: string;
  name: string;
  visitCount: number;
  paidCents: number;
  awaitingCount: number;
  unconfirmedFeeCount: number;
};

export type DirectoryTotals = { clientCount: number; visitCount: number; paidCents: number; awaitingCount: number };

export type DirectoryReconciliation = {
  clientsSpendCents: number;
  studioCollectedCents: number;
  offDocumentWithMoney: number;
  offDocumentCollectedCents: number;
  reconciled: boolean;
};

export type BuildDirectoryInput = Omit<AssembleInput, "appointments"> & {
  appointments: AssembleInput["appointments"];
  month: string;
  clientNames: ReadonlyMap<string, string>;
};

export type DirectoryResult = { rows: DirectoryRow[]; totals: DirectoryTotals; reconciliation: DirectoryReconciliation };

const FALLBACK_NAME = "Client";

export function buildDirectory(input: BuildDirectoryInput): { ok: true; value: DirectoryResult } | { ok: false; error: string } {
  const whole = assembleClientInputs(input);
  const clientIds = new Set(input.appointments.map((a) => a.clientId));
  const visitsByClient = Map.groupBy(whole.visits, (visit) => visit.clientId);
  const feesByClient = Map.groupBy(whole.feeItems, (fee) => fee.clientId);

  const sortable: { row: DirectoryRow; foldedName: string }[] = [];
  let clientsSpend = 0;
  for (const clientId of clientIds) {
    const name = input.clientNames.get(clientId) ?? FALLBACK_NAME;
    const built = buildStatementDocument({
      studioId: "directory",
      identity: { studioName: "studio", legalEntityName: null, address: null, contactEmail: null },
      client: { id: clientId, name },
      scope: { kind: "month", month: input.month },
      currency: input.studioCurrency,
      preparedOn: `${input.month}-01`,
      visits: visitsByClient.get(clientId) ?? [],
      feeItems: feesByClient.get(clientId) ?? [],
    });
    if (!built.ok) return { ok: false, error: built.error };
    const d = built.document;
    clientsSpend += d.totals.paidCents;
    if (d.totals.visitCount > 0 || d.feeItems.length > 0) {
      const row = {
        clientId, name, visitCount: d.totals.visitCount, paidCents: d.totals.paidCents,
        awaitingCount: d.awaiting.length,
        unconfirmedFeeCount: d.feeItems.filter((f) => f.state === "unconfirmed").length,
      };
      sortable.push({ row, foldedName: foldForSearch(name) });
    }
  }
  sortable.sort((a, b) => a.foldedName.localeCompare(b.foldedName) || a.row.clientId.localeCompare(b.row.clientId));
  const rows = sortable.map(({ row }) => row);

  const studioCollected = statementCollectedCents(whole.statement);
  const totals: DirectoryTotals = rows.reduce(
    (t, r) => ({ clientCount: t.clientCount + 1, visitCount: t.visitCount + r.visitCount, paidCents: t.paidCents + r.paidCents, awaitingCount: t.awaitingCount + r.awaitingCount }),
    { clientCount: 0, visitCount: 0, paidCents: 0, awaitingCount: 0 },
  );
  return {
    ok: true,
    value: {
      rows,
      totals,
      reconciliation: {
        clientsSpendCents: clientsSpend,
        studioCollectedCents: studioCollected,
        offDocumentWithMoney: whole.offDocumentWithMoney,
        offDocumentCollectedCents: whole.offDocumentCollectedCents,
        reconciled: clientsSpend + whole.offDocumentCollectedCents === studioCollected,
      },
    },
  };
}

export const DIRECTORY_PAGE_SIZES = { min: 1, max: 100, default: 25 } as const;

export function pageDirectory(result: DirectoryResult, page: number, pageSize: number = DIRECTORY_PAGE_SIZES.default) {
  const size = Number.isInteger(pageSize) ? Math.min(DIRECTORY_PAGE_SIZES.max, Math.max(DIRECTORY_PAGE_SIZES.min, pageSize)) : DIRECTORY_PAGE_SIZES.default;
  const pageCount = Math.max(1, Math.ceil(result.rows.length / size));
  const p = Number.isInteger(page) ? Math.min(pageCount, Math.max(1, page)) : 1;
  return { rows: result.rows.slice((p - 1) * size, p * size), page: p, pageCount, pageSize: size, totals: result.totals, reconciliation: result.reconciliation };
}

export type FinderClient = { id: string; name: string; preferredName: string | null; archived: boolean };
export type FinderResult = {
  clientId: string;
  displayName: string;
  archived: boolean;
  monthVisitCount: number | null;
  sameNameAsAnother: boolean;
};
export type FinderOutcome =
  | { state: "prompt"; results: [] }
  | { state: "none"; results: [] }
  | { state: "results"; results: FinderResult[]; truncated: boolean };

export const FINDER_LIMIT = 20;

export function findClients(clients: readonly FinderClient[], rawQuery: string, monthVisitCounts: ReadonlyMap<string, number> | null): FinderOutcome {
  const query = normalizeDirectoryQuery(rawQuery);
  if (query.length === 0) return { state: "prompt", results: [] };
  const scored = clients
    .map((c) => ({ c, displayName: clientDisplayName({ name: c.name, preferred_name: c.preferredName }) }))
    .filter(({ displayName }) => matchesDirectoryQuery({ displayName, email: null, phone: null }, query))
    .map((x) => ({ ...x, rank: directoryMatchRank({ displayName: x.displayName, email: null, phone: null }, query) }))
    .sort((a, b) => a.rank - b.rank || foldForSearch(a.displayName).localeCompare(foldForSearch(b.displayName)) || a.c.id.localeCompare(b.c.id));
  if (scored.length === 0) return { state: "none", results: [] };
  const shown = scored.slice(0, FINDER_LIMIT);
  const nameCount = new Map<string, number>();
  for (const s of shown) nameCount.set(foldForSearch(s.displayName), (nameCount.get(foldForSearch(s.displayName)) ?? 0) + 1);
  return {
    state: "results",
    truncated: scored.length > shown.length,
    results: shown.map(({ c, displayName }) => ({
      clientId: c.id,
      displayName,
      archived: c.archived,
      monthVisitCount: monthVisitCounts === null ? null : monthVisitCounts.get(c.id) ?? 0,
      sameNameAsAnother: (nameCount.get(foldForSearch(displayName)) ?? 0) > 1,
    })),
  };
}

export function offDocumentMoneyNotice(count: number): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  return count === 1
    ? "1 upcoming booking has a payment recorded. It is not listed on this statement because the booking has not happened yet."
    : `${count} upcoming bookings have payments recorded. They are not listed on this statement because the bookings have not happened yet.`;
}
