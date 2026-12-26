import { normalizeDirectoryQuery, rankFoldedDirectoryName } from "@/lib/clients/directory-search";
import { foldForSearch } from "@/lib/clients/name-search";
import { clientDisplayName } from "@/lib/clients/identity";

import { assembleClientInputs, statementCollectedCents, type AssembleInput } from "./statement-document-assemble";
import { buildStatementDocument, collectedFigures } from "./statement-document";

export const DIRECTORY_MONTH_NOTE = "Visits in this month, by appointment date. A payment is counted with the visit it belongs to, not on the day it was made.";

export type DirectoryRow = {
  clientId: string;
  name: string;
  visitCount: number;
  netCollectedCents: number;
  awaitingCount: number;
  unconfirmedFeeCount: number;
};

export type DirectoryTotals = { clientCount: number; visitCount: number; netCollectedCents: number; awaitingCount: number };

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
  const byClient = new Map<string, AssembleInput["appointments"][number][]>();
  for (const a of input.appointments) {
    const l = byClient.get(a.clientId);
    if (l) l.push(a);
    else byClient.set(a.clientId, [a]);
  }

  const rows: DirectoryRow[] = [];
  let clientsSpend = 0;
  let offDocument = 0;
  let offDocumentCents = 0;
  for (const [clientId, appts] of byClient) {
    const ids = new Set(appts.map((a) => a.id));
    const assembled = assembleClientInputs({
      ...input,
      appointments: appts,
      cardRows: input.cardRows.filter((c) => ids.has(c.appointmentId)),
      settlementRows: input.settlementRows.filter((s) => ids.has(s.appointmentId)),
      legacyFeeRows: input.legacyFeeRows.filter((l) => ids.has(l.appointmentId)),
    });
    offDocument += assembled.offDocumentWithMoney;
    offDocumentCents += assembled.offDocumentCollectedCents;
    const name = input.clientNames.get(clientId) ?? FALLBACK_NAME;
    const built = buildStatementDocument({
      studioId: "directory",
      identity: { studioName: "studio", legalEntityName: null, address: null, contactEmail: null },
      client: { id: clientId, name },
      scope: { kind: "month", month: input.month },
      currency: input.studioCurrency,
      preparedOn: `${input.month}-01`,
      visits: assembled.visits,
      feeItems: assembled.feeItems,
    });
    if (!built.ok) return { ok: false, error: built.error };
    const d = built.document;
    clientsSpend += d.totals.paidCents;
    if (d.totals.visitCount > 0 || d.feeItems.length > 0) {
      rows.push({ clientId, name, visitCount: d.totals.visitCount, netCollectedCents: collectedFigures(d).netCents, awaitingCount: d.awaiting.length, unconfirmedFeeCount: d.feeItems.filter((f) => f.state === "unconfirmed").length });
    }
  }
  rows.sort((a, b) => foldForSearch(a.name).localeCompare(foldForSearch(b.name)) || a.clientId.localeCompare(b.clientId));

  const whole = assembleClientInputs(input);
  const studioCollected = statementCollectedCents(whole.statement);
  const totals: DirectoryTotals = rows.reduce(
    (t, r) => ({ clientCount: t.clientCount + 1, visitCount: t.visitCount + r.visitCount, netCollectedCents: t.netCollectedCents + r.netCollectedCents, awaitingCount: t.awaitingCount + r.awaitingCount }),
    { clientCount: 0, visitCount: 0, netCollectedCents: 0, awaitingCount: 0 },
  );
  return {
    ok: true,
    value: {
      rows,
      totals,
      reconciliation: {
        clientsSpendCents: clientsSpend,
        studioCollectedCents: studioCollected,
        offDocumentWithMoney: offDocument,
        offDocumentCollectedCents: offDocumentCents,
        reconciled: clientsSpend + offDocumentCents === studioCollected,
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

type FinderEntry = { client: FinderClient; displayName: string; key: string };

export function createClientFinder(clients: readonly FinderClient[]) {
  let entries: FinderEntry[] | undefined;
  return function findClients(rawQuery: string, monthVisitCounts: ReadonlyMap<string, number> | null): FinderOutcome {
    const query = normalizeDirectoryQuery(rawQuery);
    if (!query) return { state: "prompt", results: [] };
    const folded = foldForSearch(query);
    if (!folded) return { state: "none", results: [] };
    const words = folded.split(" ");

    entries ??= clients.map((client) => {
      const displayName = clientDisplayName({ name: client.name, preferred_name: client.preferredName });
      return { client, displayName, key: foldForSearch(displayName) };
    });
    const scored = [];
    for (const entry of entries) {
      const rank = rankFoldedDirectoryName(entry.key, folded, words);
      if (rank !== Infinity) scored.push({ ...entry, rank });
    }
    if (scored.length === 0) return { state: "none", results: [] };
    scored.sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key) || a.client.id.localeCompare(b.client.id));

    const shown = scored.slice(0, FINDER_LIMIT);
    const nameCount = new Map<string, number>();
    for (const { key } of shown) nameCount.set(key, (nameCount.get(key) ?? 0) + 1);
    return {
      state: "results",
      truncated: scored.length > shown.length,
      results: shown.map(({ client, displayName, key }) => ({
        clientId: client.id,
        displayName,
        archived: client.archived,
        monthVisitCount: monthVisitCounts === null ? null : monthVisitCounts.get(client.id) ?? 0,
        sameNameAsAnother: (nameCount.get(key) ?? 0) > 1,
      })),
    };
  };
}

export function offDocumentMoneyNotice(count: number): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  return count === 1
    ? "1 upcoming booking has a payment recorded. It is not listed on this statement because the booking has not happened yet."
    : `${count} upcoming bookings have payments recorded. They are not listed on this statement because the bookings have not happened yet.`;
}
