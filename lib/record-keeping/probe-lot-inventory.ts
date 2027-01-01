export type ProbeLotInventoryRow = {
  id: string;
  probeKey: string | null;
  lotNumber: string;
  itemDescription: string;
  manufacturerName: string | null;
  expiryDate: string | null;
  dateDiscarded: string | null;
  usedUpOn?: string | null;
};

export type ProbeLotOption = {
  id: string;
  probeKey: string | null;
  lotNumber: string;
  itemDescription: string;
  manufacturerName: string | null;
  expiryDate: string | null;
  isExpired: boolean;
  dateDiscarded: string | null;
  isDiscarded: boolean;
  usedUpOn: string | null;
  isUsedUp: boolean;
};

export function isCurrentStock(option: ProbeLotOption): boolean {
  return !option.isExpired && !option.isDiscarded && !option.isUsedUp;
}

function compareExpiryDesc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? 1 : -1;
}

export function buildProbeLotOptions(
  rows: ReadonlyArray<ProbeLotInventoryRow>,
  todayIso: string,
): ProbeLotOption[] {
  const options: ProbeLotOption[] = [];
  for (const r of rows) {
    const lot = (r.lotNumber ?? "").trim();
    if (!lot) continue;
    options.push({
      id: r.id,
      probeKey: r.probeKey,
      lotNumber: lot,
      itemDescription: (r.itemDescription ?? "").trim(),
      manufacturerName: (r.manufacturerName ?? "").trim() || null,
      expiryDate: r.expiryDate,
      isExpired: r.expiryDate != null && r.expiryDate < todayIso,
      dateDiscarded: r.dateDiscarded,
      isDiscarded: r.dateDiscarded != null,
      usedUpOn: r.usedUpOn ?? null,
      isUsedUp: r.usedUpOn != null,
    });
  }
  return options.sort((a, b) => {
    const aCurrent = isCurrentStock(a);
    const bCurrent = isCurrentStock(b);
    if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
    const e = compareExpiryDesc(a.expiryDate, b.expiryDate);
    if (e !== 0) return e;
    const l = a.lotNumber.localeCompare(b.lotNumber);
    return l !== 0 ? l : a.id.localeCompare(b.id);
  });
}

export function activeProbeLotOptionsForProbe(
  options: ReadonlyArray<ProbeLotOption>,
  probeKey: string | null | undefined,
): ProbeLotOption[] {
  const key = (probeKey ?? "").trim();
  if (!key) return [];
  return options.filter((o) => isCurrentStock(o) && o.probeKey === key);
}

export function probeLotOptionsForProbe(
  options: ReadonlyArray<ProbeLotOption>,
  probeKey: string | null | undefined,
): ProbeLotOption[] {
  const key = (probeKey ?? "").trim();
  if (!key) return [];
  return options.filter((o) => o.probeKey === key);
}

export function matchesNonCurrentProbeLot(
  inventory: readonly ProbeLotOption[],
  probeKey: string,
  lot: string,
): boolean {
  const number = lot.trim().toLowerCase();
  return probeLotOptionsForProbe(inventory, probeKey).some(
    (item) => !isCurrentStock(item) && item.lotNumber.trim().toLowerCase() === number,
  );
}

export function filterProbeLotOptions(
  options: ReadonlyArray<ProbeLotOption>,
  query: string,
): ProbeLotOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  return options.filter(
    (o) =>
      o.lotNumber.toLowerCase().includes(q) ||
      o.itemDescription.toLowerCase().includes(q) ||
      (o.manufacturerName ?? "").toLowerCase().includes(q),
  );
}

export type ProbeLotAutofill =
  | { kind: "last-confirmed"; option: ProbeLotOption }
  | { kind: "only-active"; option: ProbeLotOption }
  | { kind: "choose" };

export function resolveInventoryAutofill(
  options: ReadonlyArray<ProbeLotOption>,
  probeKey: string | null | undefined,
  lastConfirmedInventoryItemId: string | null | undefined,
): ProbeLotAutofill {
  const active = activeProbeLotOptionsForProbe(options, probeKey);
  const lastId = (lastConfirmedInventoryItemId ?? "").trim();
  if (lastId) {
    const match = active.find((o) => o.id === lastId);
    if (match) return { kind: "last-confirmed", option: match };
  }
  if (active.length === 1) return { kind: "only-active", option: active[0] };
  return { kind: "choose" };
}

export const PROBE_LOT_LABEL_DELIMITER = ": ";
export function probeLotOptionLabel(o: ProbeLotOption): string {
  const head = o.itemDescription
    ? `${o.lotNumber}${PROBE_LOT_LABEL_DELIMITER}${o.itemDescription}`
    : o.lotNumber;
  const status = o.isDiscarded
    ? `DISCARDED ${o.dateDiscarded}`
    : o.isUsedUp
      ? `USED UP ${o.usedUpOn}`
      : o.expiryDate
      ? o.isExpired
        ? `EXPIRED ${o.expiryDate}`
        : `expires ${o.expiryDate}`
      : "no expiry";
  return `${head} · ${status}`;
}
